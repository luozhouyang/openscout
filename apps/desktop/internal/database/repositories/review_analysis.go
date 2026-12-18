package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// ReviewAnalysisReviewRecord is the review projection used by aspect analysis.
type ReviewAnalysisReviewRecord struct {
	ID        string
	ListingID string
	Rating    float64
	Content   string
	Language  *string
}

// ListReviewsForAnalysis returns all reviews for one listing ordered by id.
func (r *Products) ListReviewsForAnalysis(ctx context.Context, listingID string) ([]ReviewAnalysisReviewRecord, error) {
	rows, err := r.db.QueryContext(ctx, `
		SELECT id, listing_id, rating, content, language
		  FROM reviews
		 WHERE listing_id = ?
		 ORDER BY id ASC`, listingID)
	if err != nil {
		return nil, fmt.Errorf("list reviews for analysis: %w", err)
	}
	defer rows.Close()
	out := make([]ReviewAnalysisReviewRecord, 0)
	for rows.Next() {
		var (
			record   ReviewAnalysisReviewRecord
			language sql.NullString
		)
		if err := rows.Scan(&record.ID, &record.ListingID, &record.Rating, &record.Content, &language); err != nil {
			return nil, fmt.Errorf("scan analysis review: %w", err)
		}
		record.Language = nullStringPtr(language)
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list reviews for analysis: %w", err)
	}
	return out, nil
}

// ReviewAspectExtractionRecord mirrors one review_aspect_extractions row.
type ReviewAspectExtractionRecord struct {
	ReviewID         string
	ListingID        string
	ContentHash      string
	ExtractorVersion string
	Method           string
	ModelID          *string
	Status           string
	Confidence       *float64
	NeedsLLM         bool
	LLMEnhanced      bool
	LLMAttempts      int
	LLMError         *string
	AnalyzedAt       string
}

func scanReviewAspectExtraction(scanner interface{ Scan(...any) error }) (ReviewAspectExtractionRecord, error) {
	var (
		record                ReviewAspectExtractionRecord
		modelID, llmError     sql.NullString
		confidence            sql.NullFloat64
		needsLLM, llmEnhanced int
	)
	if err := scanner.Scan(
		&record.ReviewID, &record.ListingID, &record.ContentHash,
		&record.ExtractorVersion, &record.Method, &modelID, &record.Status,
		&confidence, &needsLLM, &llmEnhanced, &record.LLMAttempts,
		&llmError, &record.AnalyzedAt,
	); err != nil {
		return ReviewAspectExtractionRecord{}, err
	}
	record.ModelID = nullStringPtr(modelID)
	record.LLMError = nullStringPtr(llmError)
	if confidence.Valid {
		v := confidence.Float64
		record.Confidence = &v
	}
	record.NeedsLLM = needsLLM != 0
	record.LLMEnhanced = llmEnhanced != 0
	return record, nil
}

const reviewAspectExtractionColumns = `review_id, listing_id, content_hash, extractor_version,
	method, model_id, status, confidence, needs_llm, llm_enhanced, llm_attempts, llm_error, analyzed_at`

// ListReviewAspectExtractionsByListingIDs returns extraction cache rows for
// the supplied listings.
func (r *Products) ListReviewAspectExtractionsByListingIDs(ctx context.Context, listingIDs []string) ([]ReviewAspectExtractionRecord, error) {
	ids := uniqueAnalysisIDs(listingIDs)
	if len(ids) == 0 {
		return make([]ReviewAspectExtractionRecord, 0), nil
	}
	placeholders, args := stringPlaceholders(ids)
	rows, err := r.db.QueryContext(ctx, `
		SELECT `+reviewAspectExtractionColumns+`
		  FROM review_aspect_extractions
		 WHERE listing_id IN (`+placeholders+`)
		 ORDER BY review_id ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("list review aspect extractions: %w", err)
	}
	defer rows.Close()
	out := make([]ReviewAspectExtractionRecord, 0)
	for rows.Next() {
		record, scanErr := scanReviewAspectExtraction(rows)
		if scanErr != nil {
			return nil, fmt.Errorf("scan review aspect extraction: %w", scanErr)
		}
		out = append(out, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list review aspect extractions: %w", err)
	}
	return out, nil
}

// GetReviewAspectExtraction returns one extraction row, or nil when absent.
func (r *Products) GetReviewAspectExtraction(ctx context.Context, reviewID string) (*ReviewAspectExtractionRecord, error) {
	row := r.db.QueryRowContext(ctx, `
		SELECT `+reviewAspectExtractionColumns+`
		  FROM review_aspect_extractions
		 WHERE review_id = ?`, reviewID)
	record, err := scanReviewAspectExtraction(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get review aspect extraction: %w", err)
	}
	return &record, nil
}

// ReviewAspectMentionWrite is the validated mention data persisted with one extraction.
type ReviewAspectMentionWrite struct {
	ReviewID       string
	ListingID      string
	AspectID       string
	Sentiment      string
	SentimentScore float64
	Confidence     float64
	Quote          string
}

// SaveReviewAspectExtraction upserts one review extraction and replaces only
// that review's mentions in the same transaction.
func (r *Products) SaveReviewAspectExtraction(ctx context.Context, extraction ReviewAspectExtractionRecord, mentions []ReviewAspectMentionWrite) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin save review aspect extraction: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO review_aspect_extractions (
			review_id, listing_id, content_hash, extractor_version, method, model_id,
			status, confidence, needs_llm, llm_enhanced, llm_attempts, llm_error, analyzed_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(review_id) DO UPDATE SET
			listing_id = excluded.listing_id,
			content_hash = excluded.content_hash,
			extractor_version = excluded.extractor_version,
			method = excluded.method,
			model_id = excluded.model_id,
			status = excluded.status,
			confidence = excluded.confidence,
			needs_llm = excluded.needs_llm,
			llm_enhanced = excluded.llm_enhanced,
			llm_attempts = excluded.llm_attempts,
			llm_error = excluded.llm_error,
			analyzed_at = excluded.analyzed_at`,
		extraction.ReviewID, extraction.ListingID, extraction.ContentHash,
		extraction.ExtractorVersion, extraction.Method, nullStringValue(extraction.ModelID),
		extraction.Status, nullFloatValue(extraction.Confidence),
		boolInt(extraction.NeedsLLM), boolInt(extraction.LLMEnhanced),
		extraction.LLMAttempts, nullStringValue(extraction.LLMError), extraction.AnalyzedAt,
	); err != nil {
		return fmt.Errorf("upsert review aspect extraction: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM review_aspect_mentions WHERE review_id = ?`, extraction.ReviewID); err != nil {
		return fmt.Errorf("delete review aspect mentions: %w", err)
	}
	for _, mention := range mentions {
		reviewID := mention.ReviewID
		if reviewID == "" {
			reviewID = extraction.ReviewID
		}
		listingID := mention.ListingID
		if listingID == "" {
			listingID = extraction.ListingID
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO review_aspect_mentions (
				id, review_id, listing_id, aspect_id, sentiment, sentiment_score,
				confidence, quote, method, extractor_version, model_id, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			"ra:"+reviewID+":"+mention.AspectID, reviewID, listingID, mention.AspectID,
			mention.Sentiment, mention.SentimentScore, mention.Confidence, mention.Quote,
			extraction.Method, extraction.ExtractorVersion, nullStringValue(extraction.ModelID),
			extraction.AnalyzedAt,
		); err != nil {
			return fmt.Errorf("insert review aspect mention: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit review aspect extraction: %w", err)
	}
	return nil
}

// ReviewAspectLLMFailure records one failed per-review LLM attempt.
type ReviewAspectLLMFailure struct {
	ReviewID string
	Attempts int
	Error    string
}

// MarkReviewAspectLLMFailures increments attempt counters and stores errors
// without touching existing mentions.
func (r *Products) MarkReviewAspectLLMFailures(ctx context.Context, failures []ReviewAspectLLMFailure) error {
	if len(failures) == 0 {
		return nil
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin mark llm failures: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, failure := range failures {
		if _, err := tx.ExecContext(ctx, `
			UPDATE review_aspect_extractions
			   SET llm_attempts = ?, llm_error = ?
			 WHERE review_id = ?`, failure.Attempts, failure.Error, failure.ReviewID); err != nil {
			return fmt.Errorf("mark review aspect llm failure: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit mark llm failures: %w", err)
	}
	return nil
}

// ResetFailedReviewAspectLLM clears terminal LLM failures for one listing so a
// user-triggered retry can run them again; successful rows stay untouched.
func (r *Products) ResetFailedReviewAspectLLM(ctx context.Context, listingID string) error {
	if _, err := r.db.ExecContext(ctx, `
		UPDATE review_aspect_extractions
		   SET llm_attempts = 0, llm_error = NULL
		 WHERE listing_id = ?
		   AND llm_enhanced = 0
		   AND needs_llm = 1
		   AND (llm_attempts >= 3 OR llm_error IS NOT NULL)`, listingID); err != nil {
		return fmt.Errorf("reset failed review aspect llm: %w", err)
	}
	return nil
}

// ReviewAnalysisJobRecord mirrors one review_analysis_jobs row.
type ReviewAnalysisJobRecord struct {
	ListingID         string
	Status            string
	TotalReviews      int
	AnalyzedReviews   int
	PendingLlmReviews int
	LlmStatus         string
	Attempts          int
	LastError         *string
	Dirty             bool
	TaskID            *string
	UpdatedAt         string
}

func scanReviewAnalysisJob(scanner interface{ Scan(...any) error }) (ReviewAnalysisJobRecord, error) {
	var (
		record    ReviewAnalysisJobRecord
		lastError sql.NullString
		dirty     int
		taskID    sql.NullString
	)
	if err := scanner.Scan(
		&record.ListingID, &record.Status, &record.TotalReviews,
		&record.AnalyzedReviews, &record.PendingLlmReviews, &record.LlmStatus,
		&record.Attempts, &lastError, &dirty, &taskID, &record.UpdatedAt,
	); err != nil {
		return ReviewAnalysisJobRecord{}, err
	}
	record.LastError = nullStringPtr(lastError)
	record.TaskID = nullStringPtr(taskID)
	record.Dirty = dirty != 0
	return record, nil
}

const reviewAnalysisJobColumns = `listing_id, status, total_reviews, analyzed_reviews,
	pending_llm_reviews, llm_status, attempts, last_error, dirty, task_id, updated_at`

// GetReviewAnalysisJob returns the job row for a listing, or nil when absent.
func (r *Products) GetReviewAnalysisJob(ctx context.Context, listingID string) (*ReviewAnalysisJobRecord, error) {
	row := r.db.QueryRowContext(ctx, `SELECT `+reviewAnalysisJobColumns+` FROM review_analysis_jobs WHERE listing_id = ?`, listingID)
	record, err := scanReviewAnalysisJob(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get review analysis job: %w", err)
	}
	return &record, nil
}

// UpsertReviewAnalysisJobQueued marks one listing job queued for a new task run.
func (r *Products) UpsertReviewAnalysisJobQueued(ctx context.Context, listingID, taskID, now string) error {
	if _, err := r.db.ExecContext(ctx, `
		INSERT INTO review_analysis_jobs (
			listing_id, status, total_reviews, analyzed_reviews, pending_llm_reviews,
			llm_status, attempts, last_error, dirty, updated_at, task_id
		) VALUES (?, 'queued', 0, 0, 0, 'pending', 0, NULL, 0, ?, ?)
		ON CONFLICT(listing_id) DO UPDATE SET
			status = 'queued',
			total_reviews = 0,
			analyzed_reviews = 0,
			pending_llm_reviews = 0,
			llm_status = 'pending',
			attempts = 0,
			last_error = NULL,
			dirty = 0,
			updated_at = excluded.updated_at,
			task_id = excluded.task_id`, listingID, now, taskID); err != nil {
		return fmt.Errorf("queue review analysis job: %w", err)
	}
	return nil
}

// MarkReviewAnalysisJobDirty flags an active job to rescan after its current pass.
func (r *Products) MarkReviewAnalysisJobDirty(ctx context.Context, listingID, now string) error {
	if _, err := r.db.ExecContext(ctx, `
		UPDATE review_analysis_jobs
		   SET dirty = 1, updated_at = ?
		 WHERE listing_id = ?`, now, listingID); err != nil {
		return fmt.Errorf("mark review analysis job dirty: %w", err)
	}
	return nil
}

// StartReviewAnalysisJob moves a job to running and increments its attempt counter.
func (r *Products) StartReviewAnalysisJob(ctx context.Context, listingID, now string) error {
	if _, err := r.db.ExecContext(ctx, `
		UPDATE review_analysis_jobs
		   SET status = 'running',
		       attempts = attempts + 1,
		       updated_at = ?
		 WHERE listing_id = ?`, now, listingID); err != nil {
		return fmt.Errorf("start review analysis job: %w", err)
	}
	return nil
}

// ClearReviewAnalysisJobDirty clears the dirty flag after a rescan starts.
func (r *Products) ClearReviewAnalysisJobDirty(ctx context.Context, listingID string) error {
	if _, err := r.db.ExecContext(ctx, `
		UPDATE review_analysis_jobs SET dirty = 0 WHERE listing_id = ?`, listingID); err != nil {
		return fmt.Errorf("clear review analysis job dirty: %w", err)
	}
	return nil
}

// UpdateReviewAnalysisJob persists status, current counts, LLM status and error.
func (r *Products) UpdateReviewAnalysisJob(
	ctx context.Context,
	listingID, status string,
	totalReviews, analyzedReviews, pendingLlm int,
	llmStatus string,
	lastError *string,
	now string,
) error {
	if _, err := r.db.ExecContext(ctx, `
		UPDATE review_analysis_jobs
		   SET status = ?,
		       total_reviews = ?,
		       analyzed_reviews = ?,
		       pending_llm_reviews = ?,
		       llm_status = ?,
		       last_error = ?,
		       updated_at = ?
		 WHERE listing_id = ?`,
		status, totalReviews, analyzedReviews, pendingLlm, llmStatus,
		nullStringValue(lastError), now, listingID); err != nil {
		return fmt.Errorf("update review analysis job: %w", err)
	}
	return nil
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func nullFloatValue(value *float64) any {
	if value == nil {
		return nil
	}
	return *value
}
