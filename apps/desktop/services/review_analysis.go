package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/riverqueue/river"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// ProductReviewAnalysisInput triggers manual review aspect analysis for a product.
type ProductReviewAnalysisInput struct {
	ProductID   string `json:"productId"`
	ListingID   string `json:"listingId,omitempty"`
	RetryFailed bool   `json:"retryFailed,omitempty"`
}

// ListingReviewAnalysisInput triggers manual review aspect analysis for one listing.
type ListingReviewAnalysisInput struct {
	ListingID   string `json:"listingId"`
	RetryFailed bool   `json:"retryFailed,omitempty"`
}

// ReviewAnalysisEnqueuer is the task-engine surface used by review analysis.
type ReviewAnalysisEnqueuer interface {
	CreateTask(ctx context.Context, input taskengine.CreateTaskInput) (*taskengine.TaskRecord, error)
	GetTask(ctx context.Context, taskID string) (*taskengine.TaskRecord, error)
}

// ReviewAnalysisCoordinatorOptions configures manual trigger + worker execution.
type ReviewAnalysisCoordinatorOptions struct {
	Enqueuer ReviewAnalysisEnqueuer
	AI       reviewAspectAI
	Sink     events.Sink
	Now      func() time.Time
}

// ReviewAnalysisCoordinator implements incremental rule + AI review analysis.
type ReviewAnalysisCoordinator struct {
	db       *sql.DB
	products *repositories.Products
	enqueuer ReviewAnalysisEnqueuer
	ai       reviewAspectAI
	sink     events.Sink
	now      func() time.Time
}

const reviewAnalysisEventName = "products.reviewAnalysis.updated"

// NewReviewAnalysisCoordinator creates a coordinator backed by db.
func NewReviewAnalysisCoordinator(db *sql.DB, opts ReviewAnalysisCoordinatorOptions) *ReviewAnalysisCoordinator {
	sink := opts.Sink
	if sink == nil {
		sink = events.NopSink{}
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &ReviewAnalysisCoordinator{
		db:       db,
		products: repositories.NewProducts(db),
		enqueuer: opts.Enqueuer,
		ai:       opts.AI,
		sink:     sink,
		now:      now,
	}
}

func (c *ReviewAnalysisCoordinator) nowString() string {
	return c.now().UTC().Format("2006-01-02T15:04:05.000Z")
}

func (c *ReviewAnalysisCoordinator) emit(listingIDs []string, status, updatedAt string) {
	if c == nil || c.sink == nil || len(listingIDs) == 0 {
		return
	}
	c.sink.Emit(reviewAnalysisEventName, events.ProductReviewAnalysisUpdated{
		ListingIDs: listingIDs,
		Status:     status,
		UpdatedAt:  updatedAt,
	})
}

func newReviewAnalysisTaskID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("review-analysis-%d", time.Now().UnixNano())
	}
	return "review-analysis-" + hex.EncodeToString(b[:])
}

func reviewAnalysisTaskInFlight(status string) bool {
	switch status {
	case taskengine.StatusQueued, taskengine.StatusRunning, taskengine.StatusRetrying, taskengine.StatusScheduled:
		return true
	default:
		return false
	}
}

// EnqueueListings creates or coalesces one analysis job per listing.
func (c *ReviewAnalysisCoordinator) EnqueueListings(ctx context.Context, listingIDs []string, retryFailed bool) error {
	if c == nil || c.db == nil || c.products == nil {
		return internalError(sql.ErrConnDone)
	}
	for _, rawID := range listingIDs {
		listingID := strings.TrimSpace(rawID)
		if listingID == "" {
			continue
		}
		if retryFailed {
			if err := c.products.ResetFailedReviewAspectLLM(ctx, listingID); err != nil {
				return internalError(err)
			}
		}
		if err := c.enqueueListing(ctx, listingID); err != nil {
			return err
		}
	}
	return nil
}

func (c *ReviewAnalysisCoordinator) enqueueListing(ctx context.Context, listingID string) error {
	now := c.nowString()
	job, err := c.products.GetReviewAnalysisJob(ctx, listingID)
	if err != nil {
		return internalError(err)
	}
	if job != nil && job.TaskID != nil && strings.TrimSpace(*job.TaskID) != "" && c.enqueuer != nil {
		if task, getErr := c.enqueuer.GetTask(ctx, *job.TaskID); getErr == nil && task != nil && reviewAnalysisTaskInFlight(task.Status) {
			if err := c.products.MarkReviewAnalysisJobDirty(ctx, listingID, now); err != nil {
				return internalError(err)
			}
			c.emit([]string{listingID}, "queued", now)
			return nil
		}
	}
	if c.enqueuer == nil {
		return internalError(errors.New("review analysis task engine is not configured"))
	}
	taskID := newReviewAnalysisTaskID()
	title := listingID
	if c.db != nil {
		var storedTitle string
		if queryErr := c.db.QueryRowContext(ctx, "SELECT title FROM product_listings WHERE id = ?", listingID).Scan(&storedTitle); queryErr == nil && strings.TrimSpace(storedTitle) != "" {
			title = storedTitle
		}
	}
	_, createErr := c.enqueuer.CreateTask(ctx, taskengine.CreateTaskInput{
		ID:   taskID,
		Kind: taskengine.KindReviewAnalysis,
		Name: "Review analysis: " + title,
		Payload: map[string]any{
			"listingId": listingID,
			"trigger":   "manual",
		},
		JobArgs: taskengine.ReviewAnalysisJobArgs{TaskID: taskID, ListingID: listingID},
		InsertOpts: &river.InsertOpts{
			Queue:       taskengine.ReviewAnalysisQueue,
			MaxAttempts: 4,
		},
	})
	if createErr != nil {
		message := "Unable to start review analysis"
		if err := c.products.UpdateReviewAnalysisJob(ctx, listingID, "failed", 0, 0, 0, "failed", &message, c.nowString()); err != nil {
			return internalError(err)
		}
		c.emit([]string{listingID}, "failed", now)
		return internalError(createErr)
	}
	// review_analysis_jobs.task_id references tasks(id), so the task row must
	// exist before the queued job row links to it.
	if err := c.products.UpsertReviewAnalysisJobQueued(ctx, listingID, taskID, now); err != nil {
		return internalError(err)
	}
	c.emit([]string{listingID}, "queued", now)
	return nil
}

type reviewAnalysisProgress struct {
	Total        int
	Analyzed     int
	PendingLLM   int
	LLMEnhanced  int
	FailedLLM    int
	LastLLMError string
}

func computeReviewAnalysisProgress(
	reviews []repositories.ReviewAnalysisReviewRecord,
	extractions map[string]repositories.ReviewAspectExtractionRecord,
) reviewAnalysisProgress {
	progress := reviewAnalysisProgress{Total: len(reviews)}
	for _, review := range reviews {
		hash := reviewAspectContentHash(review.Content, review.Rating, review.Language)
		extraction, ok := extractions[review.ID]
		if !ok || extraction.ContentHash != hash {
			continue
		}
		if extraction.Status == "done" || extraction.Status == "skipped" {
			progress.Analyzed++
		}
		if extraction.LLMEnhanced {
			progress.LLMEnhanced++
		}
		if extraction.NeedsLLM && !extraction.LLMEnhanced {
			if extraction.LLMAttempts >= reviewAIMaxAttempts {
				progress.FailedLLM++
				if extraction.LLMError != nil && strings.TrimSpace(*extraction.LLMError) != "" {
					progress.LastLLMError = strings.TrimSpace(*extraction.LLMError)
				}
			} else {
				progress.PendingLLM++
			}
		}
	}
	return progress
}

func (c *ReviewAnalysisCoordinator) updateJob(
	ctx context.Context,
	listingID, status string,
	progress reviewAnalysisProgress,
	llmStatus string,
	lastError *string,
) error {
	now := c.nowString()
	if err := c.products.UpdateReviewAnalysisJob(
		ctx, listingID, status, progress.Total, progress.Analyzed,
		progress.PendingLLM, llmStatus, lastError, now,
	); err != nil {
		return err
	}
	c.emit([]string{listingID}, status, now)
	return nil
}

// RunListingReviewAnalysis is the taskengine handler entrypoint for one listing.
func (c *ReviewAnalysisCoordinator) RunListingReviewAnalysis(ctx context.Context, listingID string) error {
	if c == nil || c.db == nil || c.products == nil {
		return internalError(sql.ErrConnDone)
	}
	listingID = strings.TrimSpace(listingID)
	if listingID == "" {
		return invalidInput("listingId is required")
	}
	job, err := c.products.GetReviewAnalysisJob(ctx, listingID)
	if err != nil {
		return internalError(err)
	}
	if job == nil {
		return internalError(errors.New("review analysis job not found"))
	}
	if err := c.products.StartReviewAnalysisJob(ctx, listingID, c.nowString()); err != nil {
		return internalError(err)
	}
	c.emit([]string{listingID}, "running", c.nowString())
	for {
		if err := c.runListingReviewAnalysisPass(ctx, listingID); err != nil {
			return err
		}
		current, getErr := c.products.GetReviewAnalysisJob(ctx, listingID)
		if getErr != nil {
			return internalError(getErr)
		}
		if current != nil && current.Dirty {
			if err := c.products.ClearReviewAnalysisJobDirty(ctx, listingID); err != nil {
				return internalError(err)
			}
			continue
		}
		return nil
	}
}

func (c *ReviewAnalysisCoordinator) runListingReviewAnalysisPass(ctx context.Context, listingID string) error {
	reviews, err := c.products.ListReviewsForAnalysis(ctx, listingID)
	if err != nil {
		return internalError(err)
	}
	extractionRecords, err := c.products.ListReviewAspectExtractionsByListingIDs(ctx, []string{listingID})
	if err != nil {
		return internalError(err)
	}
	extractions := make(map[string]repositories.ReviewAspectExtractionRecord, len(extractionRecords))
	for _, record := range extractionRecords {
		extractions[record.ReviewID] = record
	}
	now := c.nowString()
	ruleProcessed := 0
	for _, review := range reviews {
		hash := reviewAspectContentHash(review.Content, review.Rating, review.Language)
		if existing, ok := extractions[review.ID]; ok &&
			existing.ContentHash == hash &&
			(existing.Status == "done" || existing.Status == "skipped") {
			continue
		}
		content := normalizeReviewContent(review.Content)
		if content == "" {
			record := repositories.ReviewAspectExtractionRecord{
				ReviewID:         review.ID,
				ListingID:        review.ListingID,
				ContentHash:      hash,
				ExtractorVersion: reviewRuleExtractorVersion,
				Method:           "rule",
				Status:           "skipped",
				NeedsLLM:         false,
				LLMEnhanced:      false,
				LLMAttempts:      0,
				AnalyzedAt:       now,
			}
			if err := c.products.SaveReviewAspectExtraction(ctx, record, nil); err != nil {
				return internalError(err)
			}
			extractions[review.ID] = record
		} else {
			mentions := extractRuleReviewAspects(review)
			record := repositories.ReviewAspectExtractionRecord{
				ReviewID:         review.ID,
				ListingID:        review.ListingID,
				ContentHash:      hash,
				ExtractorVersion: reviewRuleExtractorVersion,
				Method:           "rule",
				Status:           "done",
				NeedsLLM:         true,
				LLMEnhanced:      false,
				LLMAttempts:      0,
				AnalyzedAt:       now,
			}
			if err := c.products.SaveReviewAspectExtraction(ctx, record, mentions); err != nil {
				return internalError(err)
			}
			extractions[review.ID] = record
		}
		ruleProcessed++
		if ruleProcessed%10 == 0 {
			progress := computeReviewAnalysisProgress(reviews, extractions)
			llmStatus := "not_needed"
			if progress.PendingLLM > 0 {
				llmStatus = "pending"
			}
			if err := c.updateJob(ctx, listingID, "running", progress, llmStatus, nil); err != nil {
				return internalError(err)
			}
		}
	}

	progress := computeReviewAnalysisProgress(reviews, extractions)
	pending := make([]repositories.ReviewAnalysisReviewRecord, 0, progress.PendingLLM)
	if progress.PendingLLM > 0 {
		for _, review := range reviews {
			hash := reviewAspectContentHash(review.Content, review.Rating, review.Language)
			extraction, ok := extractions[review.ID]
			if !ok || extraction.ContentHash != hash {
				continue
			}
			if extraction.NeedsLLM && !extraction.LLMEnhanced && extraction.LLMAttempts < reviewAIMaxAttempts && normalizeReviewContent(review.Content) != "" {
				pending = append(pending, review)
			}
		}
	}
	if len(pending) == 0 {
		status := "done"
		llmStatus := "not_needed"
		var lastError *string
		if progress.FailedLLM > 0 {
			status = "partial"
			llmStatus = "failed"
			if progress.LastLLMError != "" {
				msg := progress.LastLLMError
				lastError = &msg
			}
		} else if progress.LLMEnhanced > 0 {
			llmStatus = "done"
		}
		if err := c.updateJob(ctx, listingID, status, progress, llmStatus, lastError); err != nil {
			return internalError(err)
		}
		return nil
	}

	if c.ai == nil || !c.ai.enabled(ctx) {
		if err := c.updateJob(ctx, listingID, "done", progress, "unavailable", nil); err != nil {
			return internalError(err)
		}
		return nil
	}

	systemPrompt := reviewAspectPromptSystem()
	for start := 0; start < len(pending); start += reviewAIMaxBatchSize {
		end := start + reviewAIMaxBatchSize
		if end > len(pending) {
			end = len(pending)
		}
		batch := pending[start:end]
		userPrompt, batchByID := reviewAspectPromptUser(batch)
		content, modelID, completeErr := c.ai.completeJSON(ctx, systemPrompt, userPrompt)
		if completeErr != nil {
			terminal, unavailable := classifyAIProviderError(completeErr)
			message := completeErr.Error()
			if len(message) > 400 {
				message = message[:400]
			}
			if unavailable {
				currentProgress := computeReviewAnalysisProgress(reviews, extractions)
				if err := c.updateJob(ctx, listingID, "done", currentProgress, "unavailable", &message); err != nil {
					return internalError(err)
				}
				return nil
			}
			failures := make([]repositories.ReviewAspectLLMFailure, 0, len(batch))
			retryable := false
			for _, review := range batch {
				extraction := extractions[review.ID]
				attempts := extraction.LLMAttempts + 1
				if attempts < reviewAIMaxAttempts {
					retryable = true
				}
				errText := message
				extraction.LLMAttempts = attempts
				extraction.LLMError = &errText
				extractions[review.ID] = extraction
				failures = append(failures, repositories.ReviewAspectLLMFailure{
					ReviewID: review.ID,
					Attempts: attempts,
					Error:    message,
				})
			}
			if err := c.products.MarkReviewAspectLLMFailures(ctx, failures); err != nil {
				return internalError(err)
			}
			currentProgress := computeReviewAnalysisProgress(reviews, extractions)
			if terminal || !retryable {
				if err := c.updateJob(ctx, listingID, "partial", currentProgress, "failed", &message); err != nil {
					return internalError(err)
				}
				return nil
			}
			if err := c.updateJob(ctx, listingID, "failed", currentProgress, "failed", &message); err != nil {
				return internalError(err)
			}
			return completeErr
		}
		validated, validationErr := validateReviewAspectResponse(content, batch)
		batchNow := c.nowString()
		if validationErr != nil {
			message := validationErr.Error()
			if len(message) > 400 {
				message = message[:400]
			}
			failures := make([]repositories.ReviewAspectLLMFailure, 0, len(batch))
			retryable := false
			for _, review := range batch {
				extraction := extractions[review.ID]
				attempts := extraction.LLMAttempts + 1
				if attempts < reviewAIMaxAttempts {
					retryable = true
				}
				errText := message
				extraction.LLMAttempts = attempts
				extraction.LLMError = &errText
				extractions[review.ID] = extraction
				failures = append(failures, repositories.ReviewAspectLLMFailure{
					ReviewID: review.ID,
					Attempts: attempts,
					Error:    message,
				})
			}
			if err := c.products.MarkReviewAspectLLMFailures(ctx, failures); err != nil {
				return internalError(err)
			}
			currentProgress := computeReviewAnalysisProgress(reviews, extractions)
			if retryable {
				if err := c.updateJob(ctx, listingID, "failed", currentProgress, "failed", &message); err != nil {
					return internalError(err)
				}
				return validationErr
			}
			continue
		}
		for _, review := range batch {
			mentions := validated.Mentions[review.ID]
			extraction := extractions[review.ID]
			modelValue := modelID
			extraction.Method = "llm"
			extraction.ExtractorVersion = reviewLLMExtractorVersion
			extraction.ModelID = &modelValue
			extraction.Status = "done"
			extraction.NeedsLLM = true
			extraction.LLMEnhanced = true
			extraction.LLMError = nil
			extraction.AnalyzedAt = batchNow
			if len(mentions) > 0 {
				best := mentions[0].Confidence
				extraction.Confidence = &best
			} else {
				extraction.Confidence = nil
			}
			if err := c.products.SaveReviewAspectExtraction(ctx, extraction, mentions); err != nil {
				return internalError(err)
			}
			extractions[review.ID] = extraction
		}
		if len(validated.Missing) > 0 {
			message := "AI response missing review results"
			failures := make([]repositories.ReviewAspectLLMFailure, 0, len(validated.Missing))
			retryable := false
			for _, reviewID := range validated.Missing {
				if _, ok := batchByID[reviewID]; !ok {
					continue
				}
				extraction := extractions[reviewID]
				attempts := extraction.LLMAttempts + 1
				if attempts < reviewAIMaxAttempts {
					retryable = true
				}
				errText := message
				extraction.LLMAttempts = attempts
				extraction.LLMError = &errText
				extractions[reviewID] = extraction
				failures = append(failures, repositories.ReviewAspectLLMFailure{
					ReviewID: reviewID,
					Attempts: attempts,
					Error:    message,
				})
			}
			if err := c.products.MarkReviewAspectLLMFailures(ctx, failures); err != nil {
				return internalError(err)
			}
			currentProgress := computeReviewAnalysisProgress(reviews, extractions)
			if retryable {
				if err := c.updateJob(ctx, listingID, "failed", currentProgress, "failed", &message); err != nil {
					return internalError(err)
				}
				return fmt.Errorf("review aspect AI response missing results")
			}
		}
		currentProgress := computeReviewAnalysisProgress(reviews, extractions)
		llmStatus := "pending"
		if currentProgress.PendingLLM == 0 {
			if currentProgress.FailedLLM > 0 {
				llmStatus = "failed"
			} else {
				llmStatus = "done"
			}
		}
		if err := c.updateJob(ctx, listingID, "running", currentProgress, llmStatus, nil); err != nil {
			return internalError(err)
		}
	}

	finalProgress := computeReviewAnalysisProgress(reviews, extractions)
	status := "done"
	llmStatus := "done"
	var lastError *string
	if finalProgress.FailedLLM > 0 {
		status = "partial"
		llmStatus = "failed"
		if finalProgress.LastLLMError != "" {
			msg := finalProgress.LastLLMError
			lastError = &msg
		}
	} else if finalProgress.LLMEnhanced == 0 {
		llmStatus = "not_needed"
	}
	if err := c.updateJob(ctx, listingID, status, finalProgress, llmStatus, lastError); err != nil {
		return internalError(err)
	}
	return nil
}

func currentReviewAnalysisProgress(
	ctx context.Context,
	products *repositories.Products,
	listingIDs []string,
) (map[string]reviewAnalysisProgress, error) {
	out := make(map[string]reviewAnalysisProgress, len(listingIDs))
	if len(listingIDs) == 0 {
		return out, nil
	}
	reviews, err := products.ListReviewsByListingIDs(ctx, listingIDs)
	if err != nil {
		return nil, err
	}
	extractions, err := products.ListReviewAspectExtractionsByListingIDs(ctx, listingIDs)
	if err != nil {
		return nil, err
	}
	reviewsByListing := make(map[string][]repositories.ReviewAnalysisReviewRecord, len(listingIDs))
	for _, review := range reviews {
		reviewsByListing[review.ListingID] = append(reviewsByListing[review.ListingID], repositories.ReviewAnalysisReviewRecord{
			ID:        review.ID,
			ListingID: review.ListingID,
			Rating:    review.Rating,
			Content:   review.Content,
			Language:  review.Language,
		})
	}
	extractionsByListing := make(map[string]map[string]repositories.ReviewAspectExtractionRecord, len(listingIDs))
	for _, extraction := range extractions {
		if extractionsByListing[extraction.ListingID] == nil {
			extractionsByListing[extraction.ListingID] = make(map[string]repositories.ReviewAspectExtractionRecord)
		}
		extractionsByListing[extraction.ListingID][extraction.ReviewID] = extraction
	}
	for _, listingID := range listingIDs {
		mapped := extractionsByListing[listingID]
		if mapped == nil {
			mapped = map[string]repositories.ReviewAspectExtractionRecord{}
		}
		out[listingID] = computeReviewAnalysisProgress(reviewsByListing[listingID], mapped)
	}
	return out, nil
}

// AnalyzeReviews triggers manual analysis for a product (or one of its listings).
func (s *ProductsService) AnalyzeReviews(input ProductReviewAnalysisInput) (ReviewAnalysisState, error) {
	if s == nil || s.db == nil || s.products == nil {
		return ReviewAnalysisState{}, internalError(sql.ErrConnDone)
	}
	if s.analysis == nil {
		return ReviewAnalysisState{}, internalError(errors.New("review analysis is not configured"))
	}
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return ReviewAnalysisState{}, invalidInput("productId is required")
	}
	ctx := context.Background()
	if _, err := paRequireProduct(ctx, s.products, productID); err != nil {
		return ReviewAnalysisState{}, err
	}
	productListings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return ReviewAnalysisState{}, internalError(err)
	}
	listingFilter := strings.TrimSpace(input.ListingID)
	listingIDs := make([]string, 0, len(productListings))
	if listingFilter != "" {
		found := false
		for _, listing := range productListings {
			if listing.ID == listingFilter {
				found = true
				break
			}
		}
		if !found {
			return ReviewAnalysisState{}, apperr.New(
				apperr.CodeInvalidInput,
				fmt.Sprintf("LISTING_NOT_FOUND: listing %s does not belong to product %s", listingFilter, productID),
				apperr.WithContext(map[string]any{"productId": productID, "listingId": listingFilter}),
			)
		}
		listingIDs = append(listingIDs, listingFilter)
	} else {
		for _, listing := range productListings {
			listingIDs = append(listingIDs, listing.ID)
		}
	}
	if err := s.analysis.EnqueueListings(ctx, listingIDs, input.RetryFailed); err != nil {
		return ReviewAnalysisState{}, err
	}
	return s.reviewAnalysisState(ctx, listingIDs)
}

// AnalyzeReviews triggers manual analysis for one persisted listing.
func (s *ListingsService) AnalyzeReviews(input ListingReviewAnalysisInput) (ReviewAnalysisState, error) {
	if s == nil || s.db == nil || s.listings == nil || s.products == nil {
		return ReviewAnalysisState{}, internalError(sql.ErrConnDone)
	}
	listingID := strings.TrimSpace(input.ListingID)
	if listingID == "" {
		return ReviewAnalysisState{}, invalidInput("listingId is required")
	}
	if s.analysis == nil {
		return ReviewAnalysisState{}, internalError(errors.New("review analysis is not configured"))
	}
	ctx := context.Background()
	if err := s.requireListing(ctx, listingID); err != nil {
		return ReviewAnalysisState{}, err
	}
	if err := s.analysis.EnqueueListings(ctx, []string{listingID}, input.RetryFailed); err != nil {
		return ReviewAnalysisState{}, err
	}
	return reviewAnalysisStateForListings(ctx, s.products, []string{listingID})
}
