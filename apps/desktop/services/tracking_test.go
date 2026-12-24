package services

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

func openTrackingServiceTestDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := database.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(db); err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func requireTrackingAppErrCode(t *testing.T, err error, want string) *apperr.Error {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error code %s, got nil", want)
	}
	var appErr *apperr.Error
	if !errors.As(err, &appErr) {
		t.Fatalf("error is not *apperr.Error: %v", err)
	}
	if appErr.Code != want {
		t.Fatalf("error code = %s, want %s (%v)", appErr.Code, want, err)
	}
	return appErr
}

func strPtrTrackingTest(v string) *string     { return &v }
func intPtrTrackingTest(v int) *int           { return &v }
func floatPtrTrackingTest(v float64) *float64 { return &v }

func seedTrackingProduct(t *testing.T, db *sql.DB, id, name, decision, status string) {
	t.Helper()
	now := "2026-01-01T00:00:00.000Z"
	if err := repositories.NewProducts(db).Create(context.Background(), repositories.Product{
		ID: id, CanonicalName: name, ProductType: "physical", AttributesJSON: "{}",
		Status: status, Decision: decision, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatalf("seed product %s: %v", id, err)
	}
}

func seedTrackingListing(t *testing.T, db *sql.DB, id, productID, platformID, title, url, firstSeen, lastSeen, imageURL string) {
	t.Helper()
	if _, err := db.Exec(`INSERT OR IGNORE INTO platforms (id, name, display_name, enabled, created_at) VALUES (?, ?, ?, 1, '2026-01-01T00:00:00.000Z')`,
		platformID, platformID, platformID); err != nil {
		t.Fatalf("seed platform %s: %v", platformID, err)
	}
	images := "[]"
	if imageURL != "" {
		images = fmt.Sprintf(`[%q]`, imageURL)
	}
	if _, err := db.Exec(`INSERT INTO product_listings (
		id, product_id, platform_id, market_id, external_id, url, title,
		image_urls_json, attributes_json, first_seen_at, last_seen_at
	) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, '{}', ?, ?)`,
		id, productID, platformID, "ext-"+id, url, title, images, firstSeen, lastSeen,
	); err != nil {
		t.Fatalf("seed listing %s: %v", id, err)
	}
}

func seedTrackingObservation(t *testing.T, db *sql.DB, id, listingID, observedAt string, price *float64, currency *string, rating *float64, reviewCount *int, stockStatus *string) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO product_listing_observations (
		id, listing_id, observed_at, price, currency, review_count, rating, stock_status, source_id, observation_key, created_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'test-source', ?, ?)`,
		id, listingID, observedAt, price, currency, reviewCount, rating, stockStatus, "key-"+id, observedAt,
	); err != nil {
		t.Fatalf("seed observation %s: %v", id, err)
	}
}

type trackingFakeEnqueuer struct {
	mu        sync.Mutex
	tasks     map[string]*taskengine.TaskRecord
	inputs    []taskengine.CreateTaskInput
	createErr error
}

func newTrackingFakeEnqueuer() *trackingFakeEnqueuer {
	return &trackingFakeEnqueuer{tasks: map[string]*taskengine.TaskRecord{}}
}

func (f *trackingFakeEnqueuer) CreateTask(_ context.Context, input taskengine.CreateTaskInput) (*taskengine.TaskRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inputs = append(f.inputs, input)
	if f.createErr != nil {
		return nil, f.createErr
	}
	record := &taskengine.TaskRecord{ID: input.ID, Kind: input.Kind, Name: input.Name, Status: taskengine.StatusQueued}
	f.tasks[input.ID] = record
	copied := *record
	return &copied, nil
}

func (f *trackingFakeEnqueuer) GetTask(_ context.Context, taskID string) (*taskengine.TaskRecord, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	task, ok := f.tasks[taskID]
	if !ok {
		return nil, taskengine.ErrTaskNotFound
	}
	copied := *task
	return &copied, nil
}

func (f *trackingFakeEnqueuer) setTask(task *taskengine.TaskRecord) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tasks[task.ID] = task
}

func (f *trackingFakeEnqueuer) inputCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.inputs)
}

func (f *trackingFakeEnqueuer) inputAt(index int) taskengine.CreateTaskInput {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.inputs[index]
}

func TestTrackingServiceListDefaultsObservationsDeltaAndJSON(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p1", "Alpha Mug", "watch", "provisional")
	seedTrackingProduct(t, db, "p2", "Beta Lamp", "pursue", "provisional")
	seedTrackingProduct(t, db, "p3", "Gamma Untracked", "undecided", "provisional")
	seedTrackingProduct(t, db, "p4", "Archived Watch", "watch", "archived")
	seedTrackingListing(t, db, "l1", "p1", "1688", "Alpha Mug Listing", "https://example.com/l1",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "https://img.example.com/1.jpg")
	seedTrackingListing(t, db, "l4", "p4", "1688", "Archived Listing", "https://example.com/l4",
		"2026-01-01T00:00:00.000Z", "2026-01-03T00:00:00.000Z", "")
	seedTrackingObservation(t, db, "o1", "l1", "2026-01-01T00:00:00.000Z",
		floatPtrTrackingTest(10), strPtrTrackingTest("USD"), floatPtrTrackingTest(4.2), intPtrTrackingTest(10), strPtrTrackingTest("in_stock"))
	seedTrackingObservation(t, db, "o2", "l1", "2026-01-02T00:00:00.000Z",
		floatPtrTrackingTest(8.5), strPtrTrackingTest("USD"), floatPtrTrackingTest(4.5), intPtrTrackingTest(15), strPtrTrackingTest("low_stock"))

	now := time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{DB: db, Now: func() time.Time { return now }})

	watchResult, err := svc.List(TrackingListInput{Stage: "watch", Limit: 10, Offset: 0})
	if err != nil {
		t.Fatalf("list watch: %v", err)
	}
	if watchResult.Total != 1 || watchResult.Counts.Watch != 1 || watchResult.Counts.Pursue != 1 {
		t.Fatalf("watch result totals = %+v", watchResult)
	}
	if watchResult.Warnings == nil || len(watchResult.Warnings) != 0 {
		t.Fatalf("watch warnings = %#v", watchResult.Warnings)
	}
	if len(watchResult.Items) != 1 {
		t.Fatalf("watch items len = %d", len(watchResult.Items))
	}
	item := watchResult.Items[0]
	if item.ProductID != "p1" || item.Name != "Alpha Mug" || item.Decision != "watch" {
		t.Fatalf("item = %+v", item)
	}
	if len(item.Platforms) != 1 || item.Platforms[0] != "1688" || item.ListingCount != 1 {
		t.Fatalf("item platforms/listingCount = %+v", item)
	}
	if item.ThumbnailURL == nil || *item.ThumbnailURL != "https://img.example.com/1.jpg" {
		t.Fatalf("thumbnail = %v", item.ThumbnailURL)
	}
	if item.PrimaryListing == nil || item.PrimaryListing.ID != "l1" || item.PrimaryListing.Title != "Alpha Mug Listing" ||
		item.PrimaryListing.PlatformID != "1688" || item.PrimaryListing.URL != "https://example.com/l1" {
		t.Fatalf("primary listing = %+v", item.PrimaryListing)
	}
	if item.Tracking.Cadence != "manual" || item.Tracking.PrimaryListingID == nil || *item.Tracking.PrimaryListingID != "l1" {
		t.Fatalf("tracking state = %+v", item.Tracking)
	}
	if item.Tracking.StartedAt != nil || item.Tracking.LastRefreshAt != nil || item.Tracking.LastRefreshStatus != nil {
		t.Fatalf("default tracking state should not have refresh metadata: %+v", item.Tracking)
	}
	if item.ObservationCount != 2 || item.LatestObservation == nil {
		t.Fatalf("observation count/latest = %d / %+v", item.ObservationCount, item.LatestObservation)
	}
	if item.LatestObservation.ObservedAt != "2026-01-02T00:00:00.000Z" || *item.LatestObservation.Price != 8.5 ||
		*item.LatestObservation.Currency != "USD" || *item.LatestObservation.Rating != 4.5 ||
		*item.LatestObservation.ReviewCount != 15 || *item.LatestObservation.StockStatus != "low_stock" {
		t.Fatalf("latest observation = %+v", item.LatestObservation)
	}
	if item.Delta == nil || item.Delta.Price == nil || item.Delta.Rating == nil || item.Delta.ReviewCount == nil {
		t.Fatalf("delta = %+v", item.Delta)
	}
	if item.Delta.Price.Previous != 10 || item.Delta.Price.Current != 8.5 || item.Delta.Price.Delta != -1.5 || item.Delta.Price.Currency != "USD" {
		t.Fatalf("price delta = %+v", item.Delta.Price)
	}
	if item.Delta.Rating.Previous != 4.2 || item.Delta.Rating.Current != 4.5 || item.Delta.Rating.Delta != 0.3 {
		t.Fatalf("rating delta = %+v", item.Delta.Rating)
	}
	if item.Delta.ReviewCount.Previous != 10 || item.Delta.ReviewCount.Current != 15 || item.Delta.ReviewCount.Delta != 5 {
		t.Fatalf("review delta = %+v", item.Delta.ReviewCount)
	}
	codes := make([]string, 0, len(item.NextActions))
	for _, action := range item.NextActions {
		codes = append(codes, action.Code)
	}
	wantCodes := []string{"add_keywords", "link_opportunity", "calculate_profit", "confirm_competitors", "refresh_listing"}
	if fmt.Sprint(codes) != fmt.Sprint(wantCodes) {
		t.Fatalf("nextActions = %v, want %v", codes, wantCodes)
	}

	raw, err := json.Marshal(watchResult)
	if err != nil {
		t.Fatalf("marshal list result: %v", err)
	}
	var resultJSON map[string]any
	if err := json.Unmarshal(raw, &resultJSON); err != nil {
		t.Fatalf("unmarshal list result: %v", err)
	}
	for _, key := range []string{"items", "total", "counts", "warnings"} {
		if _, ok := resultJSON[key]; !ok {
			t.Fatalf("list JSON missing %q: %s", key, raw)
		}
	}
	itemJSON := resultJSON["items"].([]any)[0].(map[string]any)
	for _, key := range []string{"productId", "name", "decision", "platforms", "listingCount", "thumbnailUrl", "primaryListing", "tracking", "latestObservation", "observationCount", "delta", "nextActions"} {
		if _, ok := itemJSON[key]; !ok {
			t.Fatalf("item JSON missing %q: %s", key, raw)
		}
	}
	if _, ok := itemJSON["opportunityScore"]; ok {
		t.Fatalf("unexpected opportunityScore in JSON: %s", raw)
	}
	if _, ok := itemJSON["profitMargin"]; ok {
		t.Fatalf("unexpected profitMargin in JSON: %s", raw)
	}
	if itemJSON["primaryListing"].(map[string]any)["platformId"] != "1688" {
		t.Fatalf("primaryListing JSON = %v", itemJSON["primaryListing"])
	}
	if itemJSON["tracking"].(map[string]any)["cadence"] != "manual" {
		t.Fatalf("tracking JSON = %v", itemJSON["tracking"])
	}
	if itemJSON["delta"].(map[string]any)["price"].(map[string]any)["currency"] != "USD" {
		t.Fatalf("delta JSON = %v", itemJSON["delta"])
	}
	if itemJSON["latestObservation"].(map[string]any)["observedAt"] != "2026-01-02T00:00:00.000Z" {
		t.Fatalf("latestObservation JSON = %v", itemJSON["latestObservation"])
	}

	pursueResult, err := svc.List(TrackingListInput{Stage: "pursue"})
	if err != nil {
		t.Fatalf("list pursue: %v", err)
	}
	if len(pursueResult.Items) != 1 || pursueResult.Total != 1 {
		t.Fatalf("pursue result = %+v", pursueResult)
	}
	pursueItem := pursueResult.Items[0]
	if pursueItem.ProductID != "p2" || pursueItem.PrimaryListing != nil || pursueItem.ObservationCount != 0 {
		t.Fatalf("pursue item = %+v", pursueItem)
	}
	if len(pursueResult.Warnings) != 1 || pursueResult.Warnings[0] != "tracking_no_listing" {
		t.Fatalf("pursue warnings = %#v", pursueResult.Warnings)
	}

	allResult, err := svc.List(TrackingListInput{Limit: 10})
	if err != nil {
		t.Fatalf("list all: %v", err)
	}
	if allResult.Total != 2 || len(allResult.Items) != 2 {
		t.Fatalf("all result = %+v", allResult)
	}
	if allResult.Items[0].ProductID != "p1" {
		t.Fatalf("all result first item = %s, want p1 (newest lastSeen)", allResult.Items[0].ProductID)
	}

	_, err = svc.List(TrackingListInput{Stage: "later"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.List(TrackingListInput{Limit: 201})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.List(TrackingListInput{Offset: -1})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestTrackingServiceCurrencyMismatchWarning(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p1", "Alpha Mug", "watch", "provisional")
	seedTrackingListing(t, db, "l1", "p1", "etsy", "Alpha Mug Listing", "https://example.com/l1",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	seedTrackingObservation(t, db, "o1", "l1", "2026-01-01T00:00:00.000Z",
		floatPtrTrackingTest(10), strPtrTrackingTest("USD"), nil, nil, nil)
	seedTrackingObservation(t, db, "o2", "l1", "2026-01-02T00:00:00.000Z",
		floatPtrTrackingTest(12), strPtrTrackingTest("EUR"), nil, nil, nil)
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{DB: db, Now: func() time.Time { return time.Now() }})
	result, err := svc.List(TrackingListInput{Stage: "watch"})
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(result.Items) != 1 || result.Items[0].Delta != nil {
		t.Fatalf("expected no price delta on currency mismatch, got %+v", result.Items)
	}
	if len(result.Warnings) != 1 || result.Warnings[0] != "tracking_price_currency_mismatch" {
		t.Fatalf("warnings = %#v", result.Warnings)
	}
}

func TestTrackingServiceUpdateSettings(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p1", "Alpha Mug", "watch", "provisional")
	seedTrackingProduct(t, db, "p2", "Beta Lamp", "undecided", "provisional")
	seedTrackingProduct(t, db, "p3", "Archived", "watch", "archived")
	seedTrackingListing(t, db, "l1", "p1", "1688", "Alpha Mug Listing", "https://example.com/l1",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	now := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{DB: db, Now: func() time.Time { return now }})

	daily, err := svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p1", Cadence: "daily"})
	if err != nil {
		t.Fatalf("set daily: %v", err)
	}
	if daily.Tracking.Cadence != "daily" {
		t.Fatalf("cadence = %q", daily.Tracking.Cadence)
	}
	if daily.Tracking.PrimaryListingID == nil || *daily.Tracking.PrimaryListingID != "l1" {
		t.Fatalf("primaryListingId = %v", daily.Tracking.PrimaryListingID)
	}
	if daily.Tracking.StartedAt == nil || *daily.Tracking.StartedAt != "2026-03-01T12:00:00.000Z" {
		t.Fatalf("startedAt = %v", daily.Tracking.StartedAt)
	}
	if daily.Tracking.NextRefreshAt == nil || *daily.Tracking.NextRefreshAt != "2026-03-02T12:00:00.000Z" {
		t.Fatalf("nextRefreshAt daily = %v", daily.Tracking.NextRefreshAt)
	}

	now = now.Add(2 * time.Hour)
	weekly, err := svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p1", Cadence: "weekly"})
	if err != nil {
		t.Fatalf("set weekly: %v", err)
	}
	if weekly.Tracking.Cadence != "weekly" || weekly.Tracking.NextRefreshAt == nil || *weekly.Tracking.NextRefreshAt != "2026-03-08T14:00:00.000Z" {
		t.Fatalf("weekly tracking = %+v", weekly.Tracking)
	}
	if weekly.Tracking.StartedAt == nil || *weekly.Tracking.StartedAt != "2026-03-01T12:00:00.000Z" {
		t.Fatalf("startedAt changed on weekly update: %v", weekly.Tracking.StartedAt)
	}

	manual, err := svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p1", Cadence: "manual"})
	if err != nil {
		t.Fatalf("set manual: %v", err)
	}
	if manual.Tracking.Cadence != "manual" || manual.Tracking.NextRefreshAt != nil {
		t.Fatalf("manual tracking = %+v", manual.Tracking)
	}
	row, err := repositories.NewTracking(db).GetSettings(context.Background(), "p1")
	if err != nil {
		t.Fatalf("get stored settings: %v", err)
	}
	if row.Cadence != "manual" || row.NextRefreshAt != nil || row.PrimaryListingID == nil || *row.PrimaryListingID != "l1" {
		t.Fatalf("stored settings = %+v", row)
	}

	_, err = svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p1", Cadence: "hourly"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "", Cadence: "daily"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "missing", Cadence: "daily"})
	appErr := requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	if appErr.Message == "" {
		t.Fatal("missing product message is empty")
	}
	_, err = svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p2", Cadence: "daily"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p3", Cadence: "daily"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestTrackingServiceRefreshEnqueueWaitingFailureAndReconcile(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p1", "Alpha Mug", "watch", "provisional")
	seedTrackingProduct(t, db, "p2", "Beta Lamp", "watch", "provisional")
	seedTrackingProduct(t, db, "p3", "Gamma Box", "watch", "provisional")
	seedTrackingProduct(t, db, "p4", "Undecided", "undecided", "provisional")
	seedTrackingProduct(t, db, "p5", "Archived", "watch", "archived")
	seedTrackingProduct(t, db, "p6", "No Listing", "watch", "provisional")
	seedTrackingListing(t, db, "l1", "p1", "1688", "Alpha Mug Listing", "https://example.com/l1",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	seedTrackingListing(t, db, "l2", "p2", "etsy", "Beta Lamp Listing", "https://example.com/l2",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	seedTrackingListing(t, db, "l3", "p3", "1688", "Gamma Box Listing", "https://example.com/l3",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")

	gdsoEnsureTask(t, db, "task-1", "tracking.refresh", "Refresh", "queued", "2026-04-01T00:00:00.000Z")
	now := time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)
	fake := newTrackingFakeEnqueuer()
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: fake, Connected: func() bool { return true },
		Now: func() time.Time { return now }, NewTaskID: func() string { return "task-1" },
	})

	result, err := svc.Refresh(TrackingRefreshInput{ProductID: "p1"})
	if err != nil {
		t.Fatalf("refresh p1: %v", err)
	}
	if result.Status != "started" || result.TaskID != "task-1" || result.Message != "" {
		t.Fatalf("refresh result = %+v", result)
	}
	rawResult, _ := json.Marshal(result)
	if string(rawResult) != `{"status":"started","taskId":"task-1"}` {
		t.Fatalf("refresh result JSON = %s", rawResult)
	}
	if fake.inputCount() != 1 {
		t.Fatalf("create task calls = %d, want 1", fake.inputCount())
	}
	input := fake.inputAt(0)
	if input.ID != "task-1" || input.Kind != taskengine.KindTrackingRefresh || input.Name == "" {
		t.Fatalf("create task input = %+v", input)
	}
	jobArgs, ok := input.JobArgs.(taskengine.TrackingRefreshJobArgs)
	if !ok {
		t.Fatalf("job args type = %T", input.JobArgs)
	}
	if jobArgs.TaskID != "task-1" || jobArgs.ProductID != "p1" || jobArgs.ListingID != "l1" {
		t.Fatalf("job args = %+v", jobArgs)
	}
	payload, ok := input.Payload.(map[string]any)
	if !ok || payload["productId"] != "p1" || payload["listingId"] != "l1" {
		t.Fatalf("payload = %#v", input.Payload)
	}
	stored, err := repositories.NewTracking(db).GetSettings(context.Background(), "p1")
	if err != nil {
		t.Fatalf("get p1 settings: %v", err)
	}
	if stored.Cadence != "manual" || stored.PrimaryListingID == nil || *stored.PrimaryListingID != "l1" ||
		stored.LastRefreshStatus == nil || *stored.LastRefreshStatus != "running" ||
		stored.LastRefreshTaskID == nil || *stored.LastRefreshTaskID != "task-1" ||
		stored.LastRefreshError != nil || stored.StartedAt == nil || *stored.StartedAt != "2026-04-01T00:00:00.000Z" {
		t.Fatalf("stored settings after refresh = %+v", stored)
	}

	// The queued in-flight task is reused instead of enqueuing a duplicate.
	again, err := svc.Refresh(TrackingRefreshInput{ProductID: "p1"})
	if err != nil {
		t.Fatalf("refresh p1 again: %v", err)
	}
	if again.Status != "started" || again.TaskID != "task-1" || fake.inputCount() != 1 {
		t.Fatalf("second refresh = %+v calls=%d", again, fake.inputCount())
	}

	// Disconnected refresh does not enqueue; daily cadence retries in 15m.
	if _, err := svc.UpdateSettings(TrackingUpdateSettingsInput{ProductID: "p2", Cadence: "daily"}); err != nil {
		t.Fatalf("set p2 daily: %v", err)
	}
	disconnectedFake := newTrackingFakeEnqueuer()
	disconnected := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: disconnectedFake, Connected: func() bool { return false },
		Now: func() time.Time { return now },
	})
	waiting, err := disconnected.Refresh(TrackingRefreshInput{ProductID: "p2"})
	if err != nil {
		t.Fatalf("refresh p2 disconnected: %v", err)
	}
	if waiting.Status != "waiting_for_browser" || waiting.Message != "tracking_extension_disconnected" || waiting.TaskID != "" {
		t.Fatalf("waiting result = %+v", waiting)
	}
	if disconnectedFake.inputCount() != 0 {
		t.Fatalf("disconnected refresh enqueued %d tasks", disconnectedFake.inputCount())
	}
	storedP2, err := repositories.NewTracking(db).GetSettings(context.Background(), "p2")
	if err != nil {
		t.Fatalf("get p2 settings: %v", err)
	}
	if storedP2.LastRefreshStatus == nil || *storedP2.LastRefreshStatus != "waiting_for_browser" ||
		storedP2.LastRefreshError == nil || *storedP2.LastRefreshError != "tracking_extension_disconnected" ||
		storedP2.NextRefreshAt == nil || *storedP2.NextRefreshAt != "2026-04-01T00:15:00.000Z" {
		t.Fatalf("p2 waiting settings = %+v", storedP2)
	}

	// Task creation failures are recorded without exposing raw errors.
	failingFake := newTrackingFakeEnqueuer()
	failingFake.createErr = errors.New("river unavailable")
	failing := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: failingFake, Connected: func() bool { return true },
		Now: func() time.Time { return now }, NewTaskID: func() string { return "task-fail" },
	})
	failed, err := failing.Refresh(TrackingRefreshInput{ProductID: "p3"})
	if err != nil {
		t.Fatalf("refresh p3 failing enqueuer: %v", err)
	}
	if failed.Status != "failed" || failed.Message != "tracking_refresh_start_failed" || failed.TaskID != "" {
		t.Fatalf("failed result = %+v", failed)
	}
	if failingFake.inputCount() != 1 {
		t.Fatalf("failing enqueuer calls = %d", failingFake.inputCount())
	}
	storedP3, err := repositories.NewTracking(db).GetSettings(context.Background(), "p3")
	if err != nil {
		t.Fatalf("get p3 settings: %v", err)
	}
	if storedP3.LastRefreshStatus == nil || *storedP3.LastRefreshStatus != "failed" ||
		storedP3.LastRefreshError == nil || *storedP3.LastRefreshError != "tracking_refresh_start_failed" ||
		storedP3.NextRefreshAt != nil {
		t.Fatalf("p3 failed settings = %+v", storedP3)
	}

	// Missing enqueuer also fails cleanly.
	noEngine := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Connected: func() bool { return true }, Now: func() time.Time { return now },
	})
	noEngineResult, err := noEngine.Refresh(TrackingRefreshInput{ProductID: "p1"})
	if err != nil {
		t.Fatalf("refresh without enqueuer: %v", err)
	}
	if noEngineResult.Status != "failed" || noEngineResult.Message != "tracking_refresh_start_failed" {
		t.Fatalf("no-engine result = %+v", noEngineResult)
	}

	_, err = svc.Refresh(TrackingRefreshInput{})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.Refresh(TrackingRefreshInput{ProductID: "missing"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.Refresh(TrackingRefreshInput{ProductID: "p4"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.Refresh(TrackingRefreshInput{ProductID: "p5"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
	_, err = svc.Refresh(TrackingRefreshInput{ProductID: "p6"})
	requireTrackingAppErrCode(t, err, apperr.CodeInvalidInput)
}

func TestTrackingServiceReconcilesRunningTasks(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	for _, id := range []string{"p1", "p2", "p3", "p4"} {
		seedTrackingProduct(t, db, id, "Product "+id, "watch", "provisional")
		seedTrackingListing(t, db, "l-"+id, id, "1688", "Listing "+id, "https://example.com/"+id,
			"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	}
	repo := repositories.NewTracking(db)
	ctx := context.Background()
	daily := "daily"
	manual := "manual"
	weekly := "weekly"
	running := "running"
	tasks := map[string]string{"p1": "t-done", "p2": "t-missing", "p3": "t-failed", "p4": "t-wait"}
	cadences := map[string]*string{"p1": &daily, "p2": &manual, "p3": &daily, "p4": &weekly}
	for _, id := range []string{"p1", "p2", "p3", "p4"} {
		gdsoEnsureTask(t, db, tasks[id], "tracking.refresh", "Refresh "+tasks[id], "queued", "2026-03-31T00:00:00.000Z")
		taskID := tasks[id]
		if _, err := repo.UpsertSettings(ctx, repositories.TrackingSettingsUpsert{
			ProductID:         id,
			Cadence:           cadences[id],
			LastRefreshStatus: repositories.StringPatch{Set: true, Value: &running},
			LastRefreshTaskID: repositories.StringPatch{Set: true, Value: &taskID},
		}, "2026-03-31T00:00:00.000Z"); err != nil {
			t.Fatalf("seed settings %s: %v", id, err)
		}
	}
	completedAt := "2026-03-31T10:00:00.000Z"
	fake := newTrackingFakeEnqueuer()
	fake.setTask(&taskengine.TaskRecord{ID: "t-done", Status: taskengine.StatusCompleted, CompletedAt: &completedAt})
	fake.setTask(&taskengine.TaskRecord{ID: "t-failed", Status: taskengine.StatusFailed})
	fake.setTask(&taskengine.TaskRecord{ID: "t-wait", Status: "waiting_for_browser"})
	now := time.Date(2026, 4, 1, 12, 0, 0, 0, time.UTC)
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: fake, Now: func() time.Time { return now },
	})
	result, err := svc.List(TrackingListInput{Stage: "watch", Limit: 10})
	if err != nil {
		t.Fatalf("list reconcile: %v", err)
	}
	if len(result.Items) != 4 || result.Counts.Watch != 4 {
		t.Fatalf("reconcile result = %+v", result)
	}

	p1, err := repo.GetSettings(ctx, "p1")
	if err != nil {
		t.Fatal(err)
	}
	if p1.LastRefreshStatus == nil || *p1.LastRefreshStatus != "completed" ||
		p1.LastRefreshAt == nil || *p1.LastRefreshAt != completedAt ||
		p1.LastRefreshError != nil ||
		p1.NextRefreshAt == nil || *p1.NextRefreshAt != "2026-04-01T10:00:00.000Z" {
		t.Fatalf("p1 reconciled = %+v", p1)
	}
	p2, err := repo.GetSettings(ctx, "p2")
	if err != nil {
		t.Fatal(err)
	}
	if p2.LastRefreshStatus == nil || *p2.LastRefreshStatus != "failed" ||
		p2.LastRefreshError == nil || *p2.LastRefreshError != "tracking_refresh_task_missing" ||
		p2.NextRefreshAt != nil {
		t.Fatalf("p2 reconciled = %+v", p2)
	}
	p3, err := repo.GetSettings(ctx, "p3")
	if err != nil {
		t.Fatal(err)
	}
	if p3.LastRefreshStatus == nil || *p3.LastRefreshStatus != "failed" ||
		p3.LastRefreshError == nil || *p3.LastRefreshError != "tracking_refresh_task_interrupted" ||
		p3.NextRefreshAt == nil || *p3.NextRefreshAt != "2026-04-01T12:30:00.000Z" {
		t.Fatalf("p3 reconciled = %+v", p3)
	}
	p4, err := repo.GetSettings(ctx, "p4")
	if err != nil {
		t.Fatal(err)
	}
	if p4.LastRefreshStatus == nil || *p4.LastRefreshStatus != "waiting_for_browser" ||
		p4.LastRefreshError == nil || *p4.LastRefreshError != "tracking_extension_disconnected" ||
		p4.NextRefreshAt == nil || *p4.NextRefreshAt != "2026-04-01T12:15:00.000Z" {
		t.Fatalf("p4 reconciled = %+v", p4)
	}

	foundCompleted := false
	for _, item := range result.Items {
		if item.ProductID == "p1" {
			foundCompleted = item.Tracking.LastRefreshStatus != nil && *item.Tracking.LastRefreshStatus == "completed" &&
				item.Tracking.LastRefreshAt != nil && *item.Tracking.LastRefreshAt == completedAt
		}
	}
	if !foundCompleted {
		t.Fatalf("list item did not include reconciled completed state: %+v", result.Items)
	}
}

type trackingFakeRefresher struct {
	mu     sync.Mutex
	inputs []TrackingListingRefreshInput
	err    error
}

func (f *trackingFakeRefresher) RefreshListing(_ context.Context, input TrackingListingRefreshInput) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inputs = append(f.inputs, input)
	return f.err
}

func (f *trackingFakeRefresher) snapshot() []TrackingListingRefreshInput {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]TrackingListingRefreshInput, len(f.inputs))
	copy(out, f.inputs)
	return out
}

func startTrackingTestEngine(t *testing.T, db *sql.DB) *taskengine.Engine {
	t.Helper()
	eng, err := taskengine.NewWithOptions(context.Background(), db, nil, taskengine.Options{
		FetchCooldown:     5 * time.Millisecond,
		FetchPollInterval: 10 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("taskengine.NewWithOptions: %v", err)
	}
	if err := eng.Start(context.Background()); err != nil {
		t.Fatalf("engine.Start: %v", err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := eng.Stop(ctx); err != nil {
			t.Errorf("engine.Stop: %v", err)
		}
	})
	return eng
}

func waitTrackingTask(t *testing.T, eng *taskengine.Engine, taskID string, cond func(*taskengine.TaskRecord) bool) *taskengine.TaskRecord {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		task, err := eng.GetTask(context.Background(), taskID)
		if err == nil && cond(task) {
			return task
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for tracking task %s (last=%+v err=%v)", taskID, task, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestTrackingRefreshHandlerCompletesTaskAndUpdatesSettings(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p1", "Alpha Mug", "watch", "provisional")
	seedTrackingListing(t, db, "l1", "p1", "1688", "Alpha Mug Listing", "https://example.com/l1",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	now := time.Date(2026, 4, 1, 12, 0, 0, 0, time.UTC)
	daily := "daily"
	listingID := "l1"
	taskID := "task-refresh-ok"
	if _, err := repositories.NewTracking(db).UpsertSettings(context.Background(), repositories.TrackingSettingsUpsert{
		ProductID:         "p1",
		Cadence:           &daily,
		PrimaryListingID:  repositories.StringPatch{Set: true, Value: &listingID},
		LastRefreshStatus: repositories.StringPatch{Set: true, Value: strPtrTrackingTest("running")},
	}, trackingISO(now.Add(-time.Hour))); err != nil {
		t.Fatalf("seed settings: %v", err)
	}

	eng := startTrackingTestEngine(t, db)
	refresher := &trackingFakeRefresher{}
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: eng, Refresher: refresher,
		Connected: func() bool { return true }, Now: func() time.Time { return now },
	})
	eng.SetHandlers(taskengine.HandlerFuncs{TrackingRefresh: svc.HandleRefreshTask})
	if _, err := eng.CreateTask(context.Background(), taskengine.CreateTaskInput{
		ID:   taskID,
		Kind: taskengine.KindTrackingRefresh,
		Name: "Tracking refresh: p1",
		Payload: map[string]any{
			"productId": "p1", "listingId": "l1", "cadence": daily,
		},
		JobArgs: taskengine.TrackingRefreshJobArgs{
			TaskID: taskID, ProductID: "p1", ListingID: "l1",
		},
	}); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	task := waitTrackingTask(t, eng, taskID, func(rec *taskengine.TaskRecord) bool {
		return rec.Status == taskengine.StatusCompleted
	})
	if task.CompletedAt == nil {
		t.Fatalf("completed tracking task missing completedAt: %+v", task)
	}
	inputs := refresher.snapshot()
	if len(inputs) != 1 {
		t.Fatalf("refresh calls = %d, want 1", len(inputs))
	}
	if inputs[0].TaskID != taskID || inputs[0].ProductID != "p1" ||
		inputs[0].ListingID != "l1" || inputs[0].PlatformID != "1688" ||
		inputs[0].URL != "https://example.com/l1" {
		t.Fatalf("unexpected refresh input: %+v", inputs[0])
	}

	stored, err := repositories.NewTracking(db).GetSettings(context.Background(), "p1")
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	if stored.LastRefreshStatus == nil || *stored.LastRefreshStatus != "completed" ||
		stored.LastRefreshAt == nil || *stored.LastRefreshAt != trackingISO(now) ||
		stored.LastRefreshError != nil ||
		stored.LastRefreshTaskID == nil || *stored.LastRefreshTaskID != taskID ||
		stored.NextRefreshAt == nil || *stored.NextRefreshAt != trackingISO(now.Add(24*time.Hour)) {
		t.Fatalf("settings after successful refresh = %+v", stored)
	}
	var attemptStatus string
	if err := db.QueryRow(`SELECT status FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`, taskID).
		Scan(&attemptStatus); err != nil {
		t.Fatal(err)
	}
	if attemptStatus != taskengine.StatusCompleted {
		t.Fatalf("attempt status = %q, want completed", attemptStatus)
	}
}

func TestTrackingRefreshHandlerFailsWithoutExtensionAndRecordsSettings(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p2", "Beta Lamp", "watch", "provisional")
	seedTrackingListing(t, db, "l2", "p2", "etsy", "Beta Lamp Listing", "https://example.com/l2",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	now := time.Date(2026, 4, 1, 12, 0, 0, 0, time.UTC)
	daily := "daily"
	listingID := "l2"
	taskID := "task-refresh-offline"
	if _, err := repositories.NewTracking(db).UpsertSettings(context.Background(), repositories.TrackingSettingsUpsert{
		ProductID:         "p2",
		Cadence:           &daily,
		PrimaryListingID:  repositories.StringPatch{Set: true, Value: &listingID},
		LastRefreshStatus: repositories.StringPatch{Set: true, Value: strPtrTrackingTest("running")},
	}, trackingISO(now.Add(-time.Hour))); err != nil {
		t.Fatalf("seed settings: %v", err)
	}

	eng := startTrackingTestEngine(t, db)
	refresher := &trackingFakeRefresher{}
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: eng, Refresher: refresher,
		Connected: func() bool { return false }, Now: func() time.Time { return now },
	})
	eng.SetHandlers(taskengine.HandlerFuncs{TrackingRefresh: svc.HandleRefreshTask})
	if _, err := eng.CreateTask(context.Background(), taskengine.CreateTaskInput{
		ID:   taskID,
		Kind: taskengine.KindTrackingRefresh,
		Name: "Tracking refresh: p2",
		Payload: map[string]any{
			"productId": "p2", "listingId": "l2", "cadence": daily,
		},
		JobArgs: taskengine.TrackingRefreshJobArgs{
			TaskID: taskID, ProductID: "p2", ListingID: "l2",
		},
	}); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	task := waitTrackingTask(t, eng, taskID, func(rec *taskengine.TaskRecord) bool {
		return rec.Status == taskengine.StatusFailed
	})
	if task.CompletedAt == nil {
		t.Fatalf("failed tracking task missing completedAt: %+v", task)
	}
	if got := len(refresher.snapshot()); got != 0 {
		t.Fatalf("refresher called %d times while disconnected", got)
	}
	stored, err := repositories.NewTracking(db).GetSettings(context.Background(), "p2")
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	if stored.LastRefreshStatus == nil || *stored.LastRefreshStatus != "failed" ||
		stored.LastRefreshError == nil || *stored.LastRefreshError != trackingErrorExtensionDisconnected ||
		stored.LastRefreshTaskID == nil || *stored.LastRefreshTaskID != taskID ||
		stored.NextRefreshAt == nil || *stored.NextRefreshAt != trackingISO(now.Add(15*time.Minute)) {
		t.Fatalf("settings after disconnected refresh = %+v", stored)
	}
}

func TestTrackingRefreshHandlerRecordsCollectorError(t *testing.T) {
	db := openTrackingServiceTestDB(t)
	seedTrackingProduct(t, db, "p3", "Gamma Box", "watch", "provisional")
	seedTrackingListing(t, db, "l3", "p3", "1688", "Gamma Box Listing", "https://example.com/l3",
		"2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "")
	now := time.Date(2026, 4, 1, 12, 0, 0, 0, time.UTC)
	daily := "daily"
	listingID := "l3"
	taskID := "task-refresh-fail"
	if _, err := repositories.NewTracking(db).UpsertSettings(context.Background(), repositories.TrackingSettingsUpsert{
		ProductID:         "p3",
		Cadence:           &daily,
		PrimaryListingID:  repositories.StringPatch{Set: true, Value: &listingID},
		LastRefreshStatus: repositories.StringPatch{Set: true, Value: strPtrTrackingTest("running")},
	}, trackingISO(now.Add(-time.Hour))); err != nil {
		t.Fatalf("seed settings: %v", err)
	}

	eng := startTrackingTestEngine(t, db)
	refresher := &trackingFakeRefresher{err: errors.New("browser collector crashed")}
	svc := NewTrackingServiceWithOptions(TrackingServiceOptions{
		DB: db, Enqueuer: eng, Refresher: refresher,
		Connected: func() bool { return true }, Now: func() time.Time { return now },
	})
	eng.SetHandlers(taskengine.HandlerFuncs{TrackingRefresh: svc.HandleRefreshTask})
	if _, err := eng.CreateTask(context.Background(), taskengine.CreateTaskInput{
		ID:   taskID,
		Kind: taskengine.KindTrackingRefresh,
		Name: "Tracking refresh: p3",
		Payload: map[string]any{
			"productId": "p3", "listingId": "l3", "cadence": daily,
		},
		JobArgs: taskengine.TrackingRefreshJobArgs{
			TaskID: taskID, ProductID: "p3", ListingID: "l3",
		},
	}); err != nil {
		t.Fatalf("CreateTask: %v", err)
	}

	task := waitTrackingTask(t, eng, taskID, func(rec *taskengine.TaskRecord) bool {
		return rec.Status == taskengine.StatusFailed
	})
	if task.CompletedAt == nil {
		t.Fatalf("failed tracking task missing completedAt: %+v", task)
	}
	if got := len(refresher.snapshot()); got != 1 {
		t.Fatalf("refresher calls = %d, want 1", got)
	}
	stored, err := repositories.NewTracking(db).GetSettings(context.Background(), "p3")
	if err != nil {
		t.Fatalf("get settings: %v", err)
	}
	if stored.LastRefreshStatus == nil || *stored.LastRefreshStatus != "failed" ||
		stored.LastRefreshError == nil || *stored.LastRefreshError != trackingErrorRefreshFailed ||
		stored.LastRefreshTaskID == nil || *stored.LastRefreshTaskID != taskID ||
		stored.NextRefreshAt == nil || *stored.NextRefreshAt != trackingISO(now.Add(30*time.Minute)) {
		t.Fatalf("settings after collector error = %+v", stored)
	}
}
