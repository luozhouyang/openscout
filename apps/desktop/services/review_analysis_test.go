package services

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

type fakeReviewEnqueuer struct {
	db      *sql.DB
	tasks   map[string]*taskengine.TaskRecord
	inputs  []taskengine.CreateTaskInput
	counter int
}

func newFakeReviewEnqueuer(db *sql.DB) *fakeReviewEnqueuer {
	return &fakeReviewEnqueuer{db: db, tasks: map[string]*taskengine.TaskRecord{}}
}

func (f *fakeReviewEnqueuer) CreateTask(ctx context.Context, input taskengine.CreateTaskInput) (*taskengine.TaskRecord, error) {
	f.inputs = append(f.inputs, input)
	f.counter++
	now := "2026-12-18T00:00:00.000Z"
	if f.db != nil {
		if _, err := f.db.ExecContext(ctx, `INSERT INTO tasks (id, type, name, status, payload_json, progress, created_at, updated_at)
			VALUES (?, ?, ?, ?, '{}', 0, ?, ?)`, input.ID, input.Kind, input.Name, taskengine.StatusQueued, now, now); err != nil {
			return nil, err
		}
	}
	task := &taskengine.TaskRecord{ID: input.ID, Kind: input.Kind, Name: input.Name, Status: taskengine.StatusQueued}
	f.tasks[input.ID] = task
	return task, nil
}

func (f *fakeReviewEnqueuer) GetTask(_ context.Context, taskID string) (*taskengine.TaskRecord, error) {
	task, ok := f.tasks[taskID]
	if !ok {
		return nil, errors.New("task not found")
	}
	return task, nil
}

type fakeReviewAspectAI struct {
	available bool
	calls     int
	response  string
	err       error
}

func (f *fakeReviewAspectAI) enabled(context.Context) bool { return f.available }

func (f *fakeReviewAspectAI) completeJSON(context.Context, string, string) (string, string, error) {
	f.calls++
	if f.err != nil {
		return "", "", f.err
	}
	return f.response, "fake-model", nil
}

type captureReviewSink struct {
	events []eventsPayload
}

type eventsPayload struct {
	name    string
	payload any
}

func (s *captureReviewSink) Emit(name string, payload any) {
	s.events = append(s.events, eventsPayload{name: name, payload: payload})
}

func seedReviewAnalysisPlatform(t *testing.T, db *sql.DB, now string) {
	t.Helper()
	mustExecProductsTest(t, db, `INSERT OR IGNORE INTO platforms (id, name, display_name, enabled, created_at)
		VALUES ('etsy', 'etsy', 'Etsy', 1, ?)`, now)
}

func TestReviewAnalysisManualTriggerRuleAndCache(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	seedReviewAnalysisPlatform(t, db, now)
	mustExecProductsTest(t, db, `INSERT INTO products (
		id, canonical_name, product_type, attributes_json, status, decision, created_at, updated_at
	) VALUES ('p1', 'Mug', 'unknown', '{}', 'confirmed', 'watch', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, product_id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l1', 'p1', 'etsy', 'e1', 'https://e.test/l1', 'Ceramic Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l2', 'etsy', 'e2', 'https://e.test/l2', 'Standalone Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r1', 'l1', 'ext-r1', 5, 'Fast shipping but flimsy packaging.', 'en', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r2', 'l1', 'ext-r2', 4, 'Lovely finish, worth the price.', 'en', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r3', 'l2', 'ext-r3', 4, 'Fast delivery.', 'en', ?, ?)`, now, now)

	enqueuer := newFakeReviewEnqueuer(db)
	sink := &captureReviewSink{}
	coordinator := NewReviewAnalysisCoordinator(db, ReviewAnalysisCoordinatorOptions{
		Enqueuer: enqueuer,
		Sink:     sink,
	})
	svc := NewProductsServiceWithOptions(db, ProductsServiceOptions{Analysis: coordinator})

	state, err := svc.AnalyzeReviews(ProductReviewAnalysisInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if state.Status != "queued" || state.TotalReviews != 2 || enqueuer.counter != 1 {
		t.Fatalf("queued state = %+v, create calls = %d", state, enqueuer.counter)
	}
	// Second trigger while queued coalesces and marks dirty instead of creating a second task.
	state, err = svc.AnalyzeReviews(ProductReviewAnalysisInput{ProductID: "p1"})
	if err != nil {
		t.Fatal(err)
	}
	if enqueuer.counter != 1 {
		t.Fatalf("coalesced create calls = %d, want 1", enqueuer.counter)
	}
	job, err := repositories.NewProducts(db).GetReviewAnalysisJob(context.Background(), "l1")
	if err != nil || job == nil || !job.Dirty || job.TaskID == nil {
		t.Fatalf("coalesced job = %+v, err=%v", job, err)
	}

	// Mark task done so the second enqueue after completion creates a new task.
	enqueuer.tasks[enqueuer.inputs[0].ID].Status = taskengine.StatusCompleted
	// Run without AI provider: rule baseline completes and AI is unavailable.
	if err := coordinator.RunListingReviewAnalysis(context.Background(), "l1"); err != nil {
		t.Fatal(err)
	}
	job, err = repositories.NewProducts(db).GetReviewAnalysisJob(context.Background(), "l1")
	if err != nil || job == nil {
		t.Fatalf("job after run = %+v, err=%v", job, err)
	}
	if job.Status != "done" || job.LlmStatus != "unavailable" || job.AnalyzedReviews != 2 ||
		job.TotalReviews != 2 || job.PendingLlmReviews != 2 {
		t.Fatalf("rule-only job = %+v", job)
	}
	extractions, err := repositories.NewProducts(db).ListReviewAspectExtractionsByListingIDs(context.Background(), []string{"l1"})
	if err != nil || len(extractions) != 2 {
		t.Fatalf("extractions = %+v, err=%v", extractions, err)
	}
	for _, extraction := range extractions {
		if extraction.Method != "rule" || extraction.LLMEnhanced || !extraction.NeedsLLM {
			t.Fatalf("rule extraction = %+v", extraction)
		}
	}
	mentions, err := repositories.NewProducts(db).ListReviewAspectMentionsByListingIDs(context.Background(), []string{"l1"})
	if err != nil || len(mentions) == 0 {
		t.Fatalf("rule mentions = %+v, err=%v", mentions, err)
	}
	if len(sink.events) == 0 {
		t.Fatal("expected review analysis events")
	}

	// Listing-scoped trigger works without a product.
	listingsSvc := NewListingsServiceWithOptions(db, ListingsServiceOptions{Analysis: coordinator})
	listState, err := listingsSvc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l2"})
	if err != nil {
		t.Fatal(err)
	}
	if listState.Status != "queued" || listState.TotalReviews != 1 {
		t.Fatalf("listing analysis state = %+v", listState)
	}
}

func TestReviewAnalysisAIIncrementalCacheAndContentChange(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	seedReviewAnalysisPlatform(t, db, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l1', 'etsy', 'e1', 'https://e.test/l1', 'Ceramic Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r1', 'l1', 'ext-r1', 5, 'Fast shipping but flimsy packaging.', 'en', ?, ?)`, now, now)

	ai := &fakeReviewAspectAI{
		available: true,
		response: `{"results":[{"reviewId":"r1","aspects":[
			{"aspectId":"shipping","sentiment":"positive","sentimentScore":0.8,"confidence":0.9,"quote":"Fast shipping"},
			{"aspectId":"packaging","sentiment":"negative","sentimentScore":-0.8,"confidence":0.85,"quote":"flimsy packaging"},
			{"aspectId":"unknown_aspect","sentiment":"neutral","sentimentScore":0,"confidence":0.9,"quote":"Fast shipping"},
			{"aspectId":"quality_material","sentiment":"negative","sentimentScore":-0.5,"confidence":0.8,"quote":"hallucinated quote"}
		]}]}`,
	}
	enqueuer := newFakeReviewEnqueuer(db)
	coordinator := NewReviewAnalysisCoordinator(db, ReviewAnalysisCoordinatorOptions{
		Enqueuer: enqueuer,
		AI:       ai,
	})
	svc := NewListingsServiceWithOptions(db, ListingsServiceOptions{Analysis: coordinator})
	if _, err := svc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l1"}); err != nil {
		t.Fatal(err)
	}
	if err := coordinator.RunListingReviewAnalysis(context.Background(), "l1"); err != nil {
		t.Fatal(err)
	}
	if ai.calls != 1 {
		t.Fatalf("AI calls = %d, want 1", ai.calls)
	}
	repo := repositories.NewProducts(db)
	mentions, err := repo.ListReviewAspectMentionsByListingIDs(context.Background(), []string{"l1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(mentions) != 2 {
		t.Fatalf("AI mentions = %+v, want 2 valid mentions", mentions)
	}
	for _, mention := range mentions {
		if mention.Method != "llm" {
			t.Fatalf("mention method = %q, want llm", mention.Method)
		}
	}
	extraction, err := repo.GetReviewAspectExtraction(context.Background(), "r1")
	if err != nil || extraction == nil || !extraction.LLMEnhanced || extraction.ModelID == nil || *extraction.ModelID != "fake-model" {
		t.Fatalf("extraction = %+v, err=%v", extraction, err)
	}
	job, err := repo.GetReviewAnalysisJob(context.Background(), "l1")
	if err != nil || job == nil || job.Status != "done" || job.LlmStatus != "done" || job.PendingLlmReviews != 0 {
		t.Fatalf("job = %+v, err=%v", job, err)
	}

	// Same content again: neither rule nor AI should run again.
	enqueuer.tasks[enqueuer.inputs[0].ID].Status = taskengine.StatusCompleted
	if _, err := svc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l1"}); err != nil {
		t.Fatal(err)
	}
	if err := coordinator.RunListingReviewAnalysis(context.Background(), "l1"); err != nil {
		t.Fatal(err)
	}
	if ai.calls != 1 {
		t.Fatalf("AI calls after unchanged rerun = %d, want 1", ai.calls)
	}

	// Content change invalidates only that review and calls AI again.
	mustExecProductsTest(t, db, `UPDATE reviews SET content = ?, rating = ? WHERE id = 'r1'`,
		"Updated review: lovely quality and fast shipping.", 5)
	enqueuer.tasks[enqueuer.inputs[1].ID].Status = taskengine.StatusCompleted
	if _, err := svc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l1"}); err != nil {
		t.Fatal(err)
	}
	if err := coordinator.RunListingReviewAnalysis(context.Background(), "l1"); err != nil {
		t.Fatal(err)
	}
	if ai.calls != 2 {
		t.Fatalf("AI calls after content change = %d, want 2", ai.calls)
	}
}

func TestReviewAnalysisAIFailureKeepsRuleAndCapsAttempts(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	seedReviewAnalysisPlatform(t, db, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l1', 'etsy', 'e1', 'https://e.test/l1', 'Ceramic Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r1', 'l1', 'ext-r1', 5, 'Fast shipping.', 'en', ?, ?)`, now, now)
	ai := &fakeReviewAspectAI{available: true, response: "not json"}
	enqueuer := newFakeReviewEnqueuer(db)
	coordinator := NewReviewAnalysisCoordinator(db, ReviewAnalysisCoordinatorOptions{Enqueuer: enqueuer, AI: ai})
	svc := NewListingsServiceWithOptions(db, ListingsServiceOptions{Analysis: coordinator})
	repo := repositories.NewProducts(db)

	for attempt := 1; attempt <= 3; attempt++ {
		if _, err := svc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l1"}); err != nil {
			t.Fatal(err)
		}
		err := coordinator.RunListingReviewAnalysis(context.Background(), "l1")
		if attempt < 3 && err == nil {
			t.Fatalf("attempt %d: expected retryable error", attempt)
		}
		if attempt == 3 && err != nil {
			t.Fatalf("attempt 3 should finalize terminal partial: %v", err)
		}
		job, getErr := repo.GetReviewAnalysisJob(context.Background(), "l1")
		if getErr != nil || job == nil {
			t.Fatalf("job attempt %d = %+v, err=%v", attempt, job, getErr)
		}
		if attempt < 3 && job.Status != "failed" {
			t.Fatalf("attempt %d job = %+v", attempt, job)
		}
		if attempt == 3 && (job.Status != "partial" || job.LlmStatus != "failed") {
			t.Fatalf("terminal job = %+v", job)
		}
		enqueuer.tasks[enqueuer.inputs[attempt-1].ID].Status = taskengine.StatusCompleted
	}
	if ai.calls != 3 {
		t.Fatalf("AI calls = %d, want 3 attempts", ai.calls)
	}
	extraction, err := repo.GetReviewAspectExtraction(context.Background(), "r1")
	if err != nil || extraction == nil || extraction.LLMEnhanced || extraction.LLMAttempts != 3 || extraction.Method != "rule" {
		t.Fatalf("failed extraction = %+v, err=%v", extraction, err)
	}
	mentions, err := repo.ListReviewAspectMentionsByListingIDs(context.Background(), []string{"l1"})
	if err != nil || len(mentions) == 0 || mentions[0].Method != "rule" {
		t.Fatalf("rule mentions after AI failure = %+v, err=%v", mentions, err)
	}
}

func TestReviewAnalysisEmptyAIResultIsSuccessAndNotRetried(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	seedReviewAnalysisPlatform(t, db, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l1', 'etsy', 'e1', 'https://e.test/l1', 'Plain Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r1', 'l1', 'ext-r1', 4, 'Nice and simple.', 'en', ?, ?)`, now, now)

	ai := &fakeReviewAspectAI{
		available: true,
		response:  `{"results":[{"reviewId":"r1","aspects":[]}]}`,
	}
	enqueuer := newFakeReviewEnqueuer(db)
	coordinator := NewReviewAnalysisCoordinator(db, ReviewAnalysisCoordinatorOptions{Enqueuer: enqueuer, AI: ai})
	svc := NewListingsServiceWithOptions(db, ListingsServiceOptions{Analysis: coordinator})
	repo := repositories.NewProducts(db)

	for attempt := 0; attempt < 2; attempt++ {
		if _, err := svc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l1"}); err != nil {
			t.Fatal(err)
		}
		if err := coordinator.RunListingReviewAnalysis(context.Background(), "l1"); err != nil {
			t.Fatal(err)
		}
		if attempt == 0 {
			enqueuer.tasks[enqueuer.inputs[0].ID].Status = taskengine.StatusCompleted
		}
	}
	if ai.calls != 1 {
		t.Fatalf("AI calls = %d, want 1 (empty result cached)", ai.calls)
	}
	extraction, err := repo.GetReviewAspectExtraction(context.Background(), "r1")
	if err != nil || extraction == nil || !extraction.LLMEnhanced || extraction.LLMAttempts != 0 {
		t.Fatalf("empty-result extraction = %+v, err=%v", extraction, err)
	}
	mentions, err := repo.ListReviewAspectMentionsByListingIDs(context.Background(), []string{"l1"})
	if err != nil || len(mentions) != 0 {
		t.Fatalf("empty-result mentions = %+v, err=%v", mentions, err)
	}
	job, err := repo.GetReviewAnalysisJob(context.Background(), "l1")
	if err != nil || job == nil || job.Status != "done" || job.LlmStatus != "done" || job.PendingLlmReviews != 0 {
		t.Fatalf("empty-result job = %+v, err=%v", job, err)
	}
}

func TestReviewAnalysisReadModelDowngradesStaleDone(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	seedReviewAnalysisPlatform(t, db, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l1', 'etsy', 'e1', 'https://e.test/l1', 'Ceramic Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r1', 'l1', 'ext-r1', 5, 'Fast shipping.', 'en', ?, ?)`, now, now)
	lang := "en"
	hash := reviewAspectContentHash("Fast shipping.", 5, &lang)
	mustExecProductsTest(t, db, `INSERT INTO review_aspect_extractions (
		review_id, listing_id, content_hash, extractor_version, method, model_id,
		status, confidence, needs_llm, llm_enhanced, llm_attempts, llm_error, analyzed_at
	) VALUES ('r1', 'l1', ?, 'rule-v1', 'rule', NULL, 'done', 0.7, 0, 0, 0, NULL, ?)`, hash, now)
	mustExecProductsTest(t, db, `INSERT INTO review_analysis_jobs (
		listing_id, status, total_reviews, analyzed_reviews, pending_llm_reviews,
		llm_status, attempts, dirty, updated_at
	) VALUES ('l1', 'done', 1, 1, 0, 'done', 1, 0, ?)`, now)

	repo := repositories.NewProducts(db)
	state, err := reviewAnalysisStateForListings(context.Background(), repo, []string{"l1"})
	if err != nil {
		t.Fatal(err)
	}
	if state.Status != "done" || state.AnalyzedReviews != 1 || state.TotalReviews != 1 {
		t.Fatalf("fresh state = %+v", state)
	}
	// Job claimed LLM done, but no extraction was LLM enhanced: method must be honest.
	if state.Method != "rule" || state.LlmStatus != "not_needed" {
		t.Fatalf("honest llm state = %+v", state)
	}

	mustExecProductsTest(t, db, `UPDATE reviews SET content = 'Changed review text.' WHERE id = 'r1'`)
	state, err = reviewAnalysisStateForListings(context.Background(), repo, []string{"l1"})
	if err != nil {
		t.Fatal(err)
	}
	if state.Status != "partial" || state.AnalyzedReviews != 0 || state.TotalReviews != 1 {
		t.Fatalf("stale state = %+v", state)
	}
}

func TestReviewAnalysisProviderErrorsCapAttempts(t *testing.T) {
	db := openProductsServiceTestDB(t)
	now := "2026-12-18T00:00:00.000Z"
	seedReviewAnalysisPlatform(t, db, now)
	mustExecProductsTest(t, db, `INSERT INTO product_listings (
		id, platform_id, external_id, url, title, image_urls_json, attributes_json,
		first_seen_at, last_seen_at
	) VALUES ('l1', 'etsy', 'e1', 'https://e.test/l1', 'Ceramic Mug', '[]', '{}', ?, ?)`, now, now)
	mustExecProductsTest(t, db, `INSERT INTO reviews (
		id, listing_id, external_id, rating, content, language, created_at, collected_at
	) VALUES ('r1', 'l1', 'ext-r1', 5, 'Fast shipping.', 'en', ?, ?)`, now, now)
	ai := &fakeReviewAspectAI{available: true, err: errors.New("provider request failed")}
	enqueuer := newFakeReviewEnqueuer(db)
	coordinator := NewReviewAnalysisCoordinator(db, ReviewAnalysisCoordinatorOptions{Enqueuer: enqueuer, AI: ai})
	svc := NewListingsServiceWithOptions(db, ListingsServiceOptions{Analysis: coordinator})
	repo := repositories.NewProducts(db)

	for attempt := 1; attempt <= 3; attempt++ {
		if _, err := svc.AnalyzeReviews(ListingReviewAnalysisInput{ListingID: "l1"}); err != nil {
			t.Fatal(err)
		}
		runErr := coordinator.RunListingReviewAnalysis(context.Background(), "l1")
		if attempt < 3 && runErr == nil {
			t.Fatalf("attempt %d: expected retryable provider error", attempt)
		}
		if attempt == 3 && runErr != nil {
			t.Fatalf("attempt 3 should stop retrying: %v", runErr)
		}
		enqueuer.tasks[enqueuer.inputs[attempt-1].ID].Status = taskengine.StatusCompleted
	}
	if ai.calls != 3 {
		t.Fatalf("AI calls = %d, want 3", ai.calls)
	}
	extraction, err := repo.GetReviewAspectExtraction(context.Background(), "r1")
	if err != nil || extraction == nil || extraction.LLMEnhanced || extraction.LLMAttempts != 3 || extraction.Method != "rule" {
		t.Fatalf("extraction after provider errors = %+v, err=%v", extraction, err)
	}
	job, err := repo.GetReviewAnalysisJob(context.Background(), "l1")
	if err != nil || job == nil || job.Status != "partial" || job.LlmStatus != "failed" {
		t.Fatalf("job after provider errors = %+v, err=%v", job, err)
	}
}
