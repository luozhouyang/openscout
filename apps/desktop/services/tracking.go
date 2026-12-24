package services

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

const (
	trackingErrorExtensionDisconnected = "tracking_extension_disconnected"
	trackingErrorTaskInterrupted       = "tracking_refresh_task_interrupted"
	trackingErrorTaskMissing           = "tracking_refresh_task_missing"
	trackingErrorStartFailed           = "tracking_refresh_start_failed"
	trackingErrorCollectorUnavailable  = "tracking_refresh_collector_unavailable"
	trackingErrorRefreshFailed         = "tracking_refresh_failed"
	trackingErrorListingMissing        = "tracking_refresh_listing_missing"
)

// TrackingListInput mirrors TrackingListInputSchema.
type TrackingListInput struct {
	Stage  string `json:"stage,omitempty"`
	Limit  int    `json:"limit,omitempty"`
	Offset int    `json:"offset,omitempty"`
}

// TrackingUpdateSettingsInput mirrors TrackingUpdateSettingsInputSchema.
type TrackingUpdateSettingsInput struct {
	ProductID string `json:"productId"`
	Cadence   string `json:"cadence"`
}

// TrackingRefreshInput mirrors TrackingRefreshInputSchema.
type TrackingRefreshInput struct {
	ProductID string `json:"productId"`
}

// TrackingObservation mirrors TrackingObservationSchema.
type TrackingObservation struct {
	ObservedAt  string   `json:"observedAt"`
	Price       *float64 `json:"price,omitempty"`
	Currency    *string  `json:"currency,omitempty"`
	Rating      *float64 `json:"rating,omitempty"`
	ReviewCount *int     `json:"reviewCount,omitempty"`
	StockStatus *string  `json:"stockStatus,omitempty"`
}

// TrackingPriceDelta mirrors the price branch of TrackingDeltaSchema.
type TrackingPriceDelta struct {
	Previous float64 `json:"previous"`
	Current  float64 `json:"current"`
	Delta    float64 `json:"delta"`
	Currency string  `json:"currency"`
}

// TrackingRatingDelta mirrors the rating branch of TrackingDeltaSchema.
type TrackingRatingDelta struct {
	Previous float64 `json:"previous"`
	Current  float64 `json:"current"`
	Delta    float64 `json:"delta"`
}

// TrackingReviewDelta mirrors the reviewCount branch of TrackingDeltaSchema.
type TrackingReviewDelta struct {
	Previous int `json:"previous"`
	Current  int `json:"current"`
	Delta    int `json:"delta"`
}

// TrackingDelta mirrors TrackingDeltaSchema.
type TrackingDelta struct {
	Price       *TrackingPriceDelta  `json:"price,omitempty"`
	Rating      *TrackingRatingDelta `json:"rating,omitempty"`
	ReviewCount *TrackingReviewDelta `json:"reviewCount,omitempty"`
}

// TrackingNextAction mirrors TrackingNextActionSchema.
type TrackingNextAction struct {
	Code string `json:"code"`
}

// TrackingPrimaryListing is the primary listing projection.
type TrackingPrimaryListing struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	PlatformID string `json:"platformId"`
	URL        string `json:"url"`
}

// TrackingState mirrors the nested tracking settings projection.
type TrackingState struct {
	Cadence           string  `json:"cadence"`
	PrimaryListingID  *string `json:"primaryListingId,omitempty"`
	StartedAt         *string `json:"startedAt,omitempty"`
	LastRefreshAt     *string `json:"lastRefreshAt,omitempty"`
	NextRefreshAt     *string `json:"nextRefreshAt,omitempty"`
	LastRefreshStatus *string `json:"lastRefreshStatus,omitempty"`
	LastRefreshError  *string `json:"lastRefreshError,omitempty"`
	LastRefreshTaskID *string `json:"lastRefreshTaskId,omitempty"`
}

// TrackedProduct mirrors TrackedProductSchema.
type TrackedProduct struct {
	ProductID         string                  `json:"productId"`
	Name              string                  `json:"name"`
	Decision          string                  `json:"decision"`
	Platforms         []string                `json:"platforms"`
	ListingCount      int                     `json:"listingCount"`
	ThumbnailURL      *string                 `json:"thumbnailUrl,omitempty"`
	OpportunityScore  *float64                `json:"opportunityScore,omitempty"`
	ProfitMargin      *float64                `json:"profitMargin,omitempty"`
	PrimaryListing    *TrackingPrimaryListing `json:"primaryListing,omitempty"`
	Tracking          TrackingState           `json:"tracking"`
	LatestObservation *TrackingObservation    `json:"latestObservation,omitempty"`
	ObservationCount  int                     `json:"observationCount"`
	Delta             *TrackingDelta          `json:"delta,omitempty"`
	NextActions       []TrackingNextAction    `json:"nextActions"`
}

// TrackingCounts mirrors the watch/pursue tab counts.
type TrackingCounts struct {
	Watch  int `json:"watch"`
	Pursue int `json:"pursue"`
}

// TrackingListResult mirrors TrackingListResultSchema.
type TrackingListResult struct {
	Items    []TrackedProduct `json:"items"`
	Total    int              `json:"total"`
	Counts   TrackingCounts   `json:"counts"`
	Warnings []string         `json:"warnings"`
}

// TrackingRefreshResult mirrors TrackingRefreshResultSchema.
type TrackingRefreshResult struct {
	Status  string `json:"status"`
	TaskID  string `json:"taskId,omitempty"`
	Message string `json:"message,omitempty"`
}

// TrackingRefreshEnqueuer is the minimal task engine surface needed by the
// tracking service. *taskengine.Engine implements it.
type TrackingRefreshEnqueuer interface {
	CreateTask(ctx context.Context, input taskengine.CreateTaskInput) (*taskengine.TaskRecord, error)
	GetTask(ctx context.Context, taskID string) (*taskengine.TaskRecord, error)
}

// TrackingListingRefreshInput identifies the listing a tracking task refreshes.
type TrackingListingRefreshInput struct {
	TaskID     string
	ProductID  string
	ListingID  string
	PlatformID string
	URL        string
}

// TrackingListingRefresher performs one actual listing refresh, typically by
// dispatching a collection request to the browser extension collector.
type TrackingListingRefresher interface {
	RefreshListing(ctx context.Context, input TrackingListingRefreshInput) error
}

// TrackingServiceOptions configures a TrackingService.
type TrackingServiceOptions struct {
	DB        *sql.DB
	Enqueuer  TrackingRefreshEnqueuer
	Refresher TrackingListingRefresher
	Connected func() bool
	Now       func() time.Time
	NewTaskID func() string
}

// TrackingService exposes tracking bindings to the frontend.
type TrackingService struct {
	db        *sql.DB
	products  *repositories.Products
	tracking  *repositories.Tracking
	enqueuer  TrackingRefreshEnqueuer
	refresher TrackingListingRefresher
	connected func() bool
	now       func() time.Time
	newID     func() string
}

// NewTrackingService creates a TrackingService backed by db with an optional
// task engine/enqueuer used for manual refresh.
func NewTrackingService(db *sql.DB, enqueuer ...TrackingRefreshEnqueuer) *TrackingService {
	opts := TrackingServiceOptions{DB: db}
	if len(enqueuer) > 0 {
		opts.Enqueuer = enqueuer[0]
	}
	return NewTrackingServiceWithOptions(opts)
}

// NewTrackingServiceWithOptions creates a TrackingService with injectable
// dependencies. Auto cadence defaults to manual; Connected defaults to true
// for callers that opt in without a transport probe.
func NewTrackingServiceWithOptions(opts TrackingServiceOptions) *TrackingService {
	connected := opts.Connected
	if connected == nil {
		connected = func() bool { return true }
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	newID := opts.NewTaskID
	if newID == nil {
		newID = func() string { return trackingNewID("task") }
	}
	return &TrackingService{
		db:        opts.DB,
		products:  repositories.NewProducts(opts.DB),
		tracking:  repositories.NewTracking(opts.DB),
		enqueuer:  opts.Enqueuer,
		refresher: opts.Refresher,
		connected: connected,
		now:       nowFn,
		newID:     newID,
	}
}

func trackingNewID(prefix string) string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(buf)
}

func trackingISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000Z")
}

func trackingPlusMinutes(t time.Time, minutes int) time.Time {
	return t.UTC().Add(time.Duration(minutes) * time.Minute)
}

func trackingValidCadence(cadence string) bool {
	return cadence == "manual" || cadence == "daily" || cadence == "weekly"
}

func trackingStringPatch(value *string) repositories.StringPatch {
	return repositories.StringPatch{Set: true, Value: value}
}

func trackingStringPtr(value string) *string {
	return &value
}

func trackingNextRefreshPatch(cadence string, next time.Time) repositories.StringPatch {
	if cadence == "manual" {
		return repositories.StringPatch{Set: true, Value: nil}
	}
	value := trackingISO(next)
	return repositories.StringPatch{Set: true, Value: &value}
}

func trackingPickPrimaryListing(listings []repositories.ProductListingRecord, preferredID *string) *repositories.ProductListingRecord {
	if len(listings) == 0 {
		return nil
	}
	if preferredID != nil {
		for i := range listings {
			if listings[i].ID == *preferredID {
				selected := listings[i]
				return &selected
			}
		}
	}
	sorted := make([]repositories.ProductListingRecord, len(listings))
	copy(sorted, listings)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].FirstSeenAt != sorted[j].FirstSeenAt {
			return sorted[i].FirstSeenAt < sorted[j].FirstSeenAt
		}
		return sorted[i].ID < sorted[j].ID
	})
	selected := sorted[0]
	return &selected
}

type trackingWarningCollector struct {
	seen map[string]bool
	list []string
}

func newTrackingWarnings() *trackingWarningCollector {
	return &trackingWarningCollector{seen: map[string]bool{}, list: make([]string, 0)}
}

func (w *trackingWarningCollector) add(code string) {
	if w.seen[code] {
		return
	}
	w.seen[code] = true
	w.list = append(w.list, code)
}

func trackingTaskInFlight(status string) bool {
	switch status {
	case taskengine.StatusQueued, taskengine.StatusScheduled, taskengine.StatusRetrying, taskengine.StatusRunning:
		return true
	default:
		return false
	}
}

func trackingTaskTerminalFailure(status string) bool {
	switch status {
	case "paused", taskengine.StatusFailed, taskengine.StatusCancelled:
		return true
	default:
		return false
	}
}

// List returns tracked products for the requested stage with tab counts.
func (s *TrackingService) List(input TrackingListInput) (TrackingListResult, error) {
	ctx := context.Background()
	if input.Stage != "" && input.Stage != "watch" && input.Stage != "pursue" {
		return TrackingListResult{}, invalidInput("invalid tracking stage: " + input.Stage)
	}
	if input.Limit < 0 || input.Limit > 200 {
		return TrackingListResult{}, invalidInput("limit must be between 1 and 200")
	}
	if input.Offset < 0 {
		return TrackingListResult{}, invalidInput("offset must not be negative")
	}
	limit := input.Limit
	if limit == 0 {
		limit = 50
	}
	now := s.now()
	if err := s.reconcile(ctx, now); err != nil {
		return TrackingListResult{}, internalError(err)
	}
	watchPage, err := s.products.ListFiltered(ctx, repositories.ProductListQuery{
		Decision: "watch", Limit: 1, Offset: 0,
	})
	if err != nil {
		return TrackingListResult{}, internalError(err)
	}
	pursuePage, err := s.products.ListFiltered(ctx, repositories.ProductListQuery{
		Decision: "pursue", Limit: 1, Offset: 0,
	})
	if err != nil {
		return TrackingListResult{}, internalError(err)
	}
	counts := TrackingCounts{Watch: watchPage.Total, Pursue: pursuePage.Total}
	warnings := newTrackingWarnings()

	var rows []repositories.ProductListRow
	total := 0
	if input.Stage != "" {
		page, err := s.products.ListFiltered(ctx, repositories.ProductListQuery{
			Decision: input.Stage, Limit: limit, Offset: input.Offset,
		})
		if err != nil {
			return TrackingListResult{}, internalError(err)
		}
		rows = page.Items
		total = page.Total
	} else {
		window := input.Offset + limit
		watch, err := s.products.ListFiltered(ctx, repositories.ProductListQuery{
			Decision: "watch", Limit: window, Offset: 0,
		})
		if err != nil {
			return TrackingListResult{}, internalError(err)
		}
		pursue, err := s.products.ListFiltered(ctx, repositories.ProductListQuery{
			Decision: "pursue", Limit: window, Offset: 0,
		})
		if err != nil {
			return TrackingListResult{}, internalError(err)
		}
		combined := append(append([]repositories.ProductListRow{}, watch.Items...), pursue.Items...)
		sort.Slice(combined, func(i, j int) bool {
			left, right := "", ""
			if combined[i].LastSeenAt != nil {
				left = *combined[i].LastSeenAt
			}
			if combined[j].LastSeenAt != nil {
				right = *combined[j].LastSeenAt
			}
			if left != right {
				return left > right
			}
			return combined[i].ID < combined[j].ID
		})
		start := input.Offset
		if start > len(combined) {
			start = len(combined)
		}
		end := input.Offset + limit
		if end > len(combined) {
			end = len(combined)
		}
		rows = combined[start:end]
		total = counts.Watch + counts.Pursue
	}

	items := make([]TrackedProduct, 0, len(rows))
	for _, row := range rows {
		built, err := s.buildTracked(ctx, row, warnings)
		if err != nil {
			return TrackingListResult{}, internalError(err)
		}
		if built != nil {
			items = append(items, *built)
		}
	}
	return TrackingListResult{
		Items:    items,
		Total:    total,
		Counts:   counts,
		Warnings: warnings.list,
	}, nil
}

// ListTrackedProducts is an alias for List.
func (s *TrackingService) ListTrackedProducts(input TrackingListInput) (TrackingListResult, error) {
	return s.List(input)
}

// UpdateSettings changes a tracked product's cadence and returns the row.
func (s *TrackingService) UpdateSettings(input TrackingUpdateSettingsInput) (TrackedProduct, error) {
	ctx := context.Background()
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return TrackedProduct{}, invalidInput("productId is required")
	}
	if !trackingValidCadence(input.Cadence) {
		return TrackedProduct{}, invalidInput("invalid tracking cadence: " + input.Cadence)
	}
	if _, err := s.requireTracked(ctx, productID); err != nil {
		return TrackedProduct{}, err
	}
	now := s.now()
	existing, err := s.tracking.GetSettings(ctx, productID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return TrackedProduct{}, internalError(err)
	}
	if errors.Is(err, sql.ErrNoRows) {
		existing = nil
	}
	listings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return TrackedProduct{}, internalError(err)
	}
	var preferred *string
	if existing != nil {
		preferred = existing.PrimaryListingID
	}
	primary := trackingPickPrimaryListing(listings, preferred)
	startedAt := trackingISO(now)
	if existing != nil && existing.StartedAt != nil && *existing.StartedAt != "" {
		startedAt = *existing.StartedAt
	}
	var nextPatch repositories.StringPatch
	if input.Cadence == "manual" {
		nextPatch = repositories.StringPatch{Set: true, Value: nil}
	} else if nextAt, ok := taskengine.NextCadenceAt(input.Cadence, now); ok {
		nextPatch = trackingStringPatch(trackingStringPtr(trackingISO(nextAt)))
	} else {
		nextPatch = repositories.StringPatch{Set: true, Value: nil}
	}
	cadence := input.Cadence
	patch := repositories.TrackingSettingsUpsert{
		ProductID:     productID,
		Cadence:       &cadence,
		StartedAt:     trackingStringPatch(trackingStringPtr(startedAt)),
		NextRefreshAt: nextPatch,
	}
	if primary != nil {
		patch.PrimaryListingID = trackingStringPatch(trackingStringPtr(primary.ID))
	}
	if _, err := s.tracking.UpsertSettings(ctx, patch, trackingISO(now)); err != nil {
		return TrackedProduct{}, internalError(err)
	}
	summary, err := s.products.Summary(ctx, productID)
	if err != nil {
		return TrackedProduct{}, wrapRepoError(err, "product not found", map[string]any{"id": productID})
	}
	built, err := s.buildTracked(ctx, summary, newTrackingWarnings())
	if err != nil {
		return TrackedProduct{}, internalError(err)
	}
	if built == nil {
		return TrackedProduct{}, invalidInput("TRACKING_NOT_TRACKED: product " + productID + " must be watch or pursue")
	}
	return *built, nil
}

// UpdateTrackingSettings is an alias for UpdateSettings.
func (s *TrackingService) UpdateTrackingSettings(input TrackingUpdateSettingsInput) (TrackedProduct, error) {
	return s.UpdateSettings(input)
}

// Refresh reconciles stale state and requests a tracking refresh task.
func (s *TrackingService) Refresh(input TrackingRefreshInput) (TrackingRefreshResult, error) {
	ctx := context.Background()
	productID := strings.TrimSpace(input.ProductID)
	if productID == "" {
		return TrackingRefreshResult{}, invalidInput("productId is required")
	}
	if _, err := s.requireTracked(ctx, productID); err != nil {
		return TrackingRefreshResult{}, err
	}
	now := s.now()
	if err := s.reconcile(ctx, now); err != nil {
		return TrackingRefreshResult{}, internalError(err)
	}
	existing, err := s.tracking.GetSettings(ctx, productID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return TrackingRefreshResult{}, internalError(err)
	}
	if errors.Is(err, sql.ErrNoRows) {
		existing = nil
	}
	listings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return TrackingRefreshResult{}, internalError(err)
	}
	var preferred *string
	if existing != nil {
		preferred = existing.PrimaryListingID
	}
	listing := trackingPickPrimaryListing(listings, preferred)
	if listing == nil {
		return TrackingRefreshResult{}, invalidInput("TRACKING_NO_LISTING: product " + productID + " has no listing")
	}
	cadence := "manual"
	startedAt := trackingISO(now)
	if existing != nil {
		if existing.Cadence != "" {
			cadence = existing.Cadence
		}
		if existing.StartedAt != nil && *existing.StartedAt != "" {
			startedAt = *existing.StartedAt
		}
	}
	if !s.connected() {
		message := trackingErrorExtensionDisconnected
		_, err := s.tracking.UpsertSettings(ctx, repositories.TrackingSettingsUpsert{
			ProductID:         productID,
			Cadence:           &cadence,
			PrimaryListingID:  trackingStringPatch(trackingStringPtr(listing.ID)),
			StartedAt:         trackingStringPatch(trackingStringPtr(startedAt)),
			LastRefreshStatus: trackingStringPatch(trackingStringPtr("waiting_for_browser")),
			LastRefreshError:  trackingStringPatch(trackingStringPtr(message)),
			NextRefreshAt:     trackingNextRefreshPatch(cadence, trackingPlusMinutes(now, 15)),
		}, trackingISO(now))
		if err != nil {
			return TrackingRefreshResult{}, internalError(err)
		}
		return TrackingRefreshResult{Status: "waiting_for_browser", Message: message}, nil
	}
	var task *taskengine.TaskRecord
	if s.enqueuer != nil && existing != nil && existing.LastRefreshTaskID != nil && strings.TrimSpace(*existing.LastRefreshTaskID) != "" {
		previous, getErr := s.enqueuer.GetTask(ctx, *existing.LastRefreshTaskID)
		if getErr == nil && previous != nil && trackingTaskInFlight(previous.Status) {
			task = previous
		}
	}
	if task == nil {
		if s.enqueuer == nil {
			return s.recordFailure(ctx, productID, now, cadence, "")
		}
		taskID := s.newID()
		created, createErr := s.enqueuer.CreateTask(ctx, taskengine.CreateTaskInput{
			ID:   taskID,
			Kind: taskengine.KindTrackingRefresh,
			Name: "Tracking refresh: " + listing.Title,
			Payload: map[string]any{
				"productId": productID,
				"listingId": listing.ID,
				"cadence":   cadence,
			},
			JobArgs: taskengine.TrackingRefreshJobArgs{
				TaskID:    taskID,
				ProductID: productID,
				ListingID: listing.ID,
			},
		})
		if createErr != nil {
			return s.recordFailure(ctx, productID, now, cadence, "")
		}
		task = created
		if task == nil {
			task = &taskengine.TaskRecord{ID: taskID, Status: taskengine.StatusQueued}
		}
	}
	_, err = s.tracking.UpsertSettings(ctx, repositories.TrackingSettingsUpsert{
		ProductID:         productID,
		Cadence:           &cadence,
		PrimaryListingID:  trackingStringPatch(trackingStringPtr(listing.ID)),
		StartedAt:         trackingStringPatch(trackingStringPtr(startedAt)),
		LastRefreshStatus: trackingStringPatch(trackingStringPtr("running")),
		LastRefreshError:  repositories.StringPatch{Set: true, Value: nil},
		LastRefreshTaskID: trackingStringPatch(trackingStringPtr(task.ID)),
	}, trackingISO(now))
	if err != nil {
		return TrackingRefreshResult{}, internalError(err)
	}
	return TrackingRefreshResult{Status: "started", TaskID: task.ID}, nil
}

// HandleRefreshTask is the task engine handler for tracking_refresh jobs. It
// executes one real listing refresh through the configured collector and
// records the outcome on product_tracking_settings. Without a paired extension
// or configured collector it fails explicitly instead of reporting success.
func (s *TrackingService) HandleRefreshTask(ctx context.Context, args taskengine.TrackingRefreshJobArgs) error {
	if ctx == nil {
		ctx = context.Background()
	}
	if s == nil || s.db == nil || s.products == nil || s.tracking == nil {
		return taskengine.Permanent(errors.New("tracking refresh: service is not configured"))
	}
	productID := strings.TrimSpace(args.ProductID)
	if productID == "" {
		return taskengine.Permanent(invalidInput("productId is required"))
	}
	if _, err := s.requireTracked(ctx, productID); err != nil {
		return taskengine.Permanent(err)
	}
	existing, err := s.tracking.GetSettings(ctx, productID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("tracking refresh: load settings for %s: %w", productID, err)
	}
	if errors.Is(err, sql.ErrNoRows) {
		existing = nil
	}
	cadence := "manual"
	if existing != nil && strings.TrimSpace(existing.Cadence) != "" {
		cadence = existing.Cadence
	}
	listings, err := s.products.ListingsByProduct(ctx, productID)
	if err != nil {
		return fmt.Errorf("tracking refresh: list listings for %s: %w", productID, err)
	}
	var preferred *string
	if listingID := strings.TrimSpace(args.ListingID); listingID != "" {
		preferred = &listingID
	} else if existing != nil {
		preferred = existing.PrimaryListingID
	}
	listing := trackingPickPrimaryListing(listings, preferred)
	now := s.now()
	taskID := strings.TrimSpace(args.TaskID)
	if listing == nil {
		recordErr := s.saveRefreshSettings(ctx, productID, "", taskID, cadence, "failed",
			trackingErrorListingMissing, existing, now, trackingPlusMinutes(now, 30))
		base := invalidInput("TRACKING_NO_LISTING: product " + productID + " has no listing")
		if recordErr != nil {
			return taskengine.Permanent(errors.Join(base, recordErr))
		}
		return taskengine.Permanent(base)
	}
	if !s.connected() {
		recordErr := s.saveRefreshSettings(ctx, productID, listing.ID, taskID, cadence, "failed",
			trackingErrorExtensionDisconnected, existing, now, trackingPlusMinutes(now, 15))
		base := fmt.Errorf("tracking refresh %s: %s", productID, trackingErrorExtensionDisconnected)
		if recordErr != nil {
			return taskengine.Permanent(errors.Join(base, recordErr))
		}
		return taskengine.Permanent(base)
	}
	if s.refresher == nil {
		recordErr := s.saveRefreshSettings(ctx, productID, listing.ID, taskID, cadence, "failed",
			trackingErrorCollectorUnavailable, existing, now, trackingPlusMinutes(now, 15))
		base := fmt.Errorf("tracking refresh %s: %s", productID, trackingErrorCollectorUnavailable)
		if recordErr != nil {
			return taskengine.Permanent(errors.Join(base, recordErr))
		}
		return taskengine.Permanent(base)
	}
	if err := s.refresher.RefreshListing(ctx, TrackingListingRefreshInput{
		TaskID:     taskID,
		ProductID:  productID,
		ListingID:  listing.ID,
		PlatformID: listing.PlatformID,
		URL:        listing.URL,
	}); err != nil {
		recordErr := s.saveRefreshSettings(ctx, productID, listing.ID, taskID, cadence, "failed",
			trackingErrorRefreshFailed, existing, now, trackingPlusMinutes(now, 30))
		base := fmt.Errorf("tracking refresh %s: %w", listing.ID, err)
		if recordErr != nil {
			return taskengine.Permanent(errors.Join(base, recordErr))
		}
		return taskengine.Permanent(base)
	}
	var nextAt time.Time
	if next, ok := taskengine.NextCadenceAt(cadence, now); ok {
		nextAt = next
	}
	if err := s.saveRefreshSettings(ctx, productID, listing.ID, taskID, cadence, "completed",
		"", existing, now, nextAt); err != nil {
		return fmt.Errorf("tracking refresh: record success for %s: %w", productID, err)
	}
	return nil
}

func (s *TrackingService) saveRefreshSettings(
	ctx context.Context,
	productID, listingID, taskID, cadence, status, errCode string,
	existing *repositories.TrackingSettings,
	now, next time.Time,
) error {
	upsert := repositories.TrackingSettingsUpsert{
		ProductID:         productID,
		Cadence:           &cadence,
		LastRefreshStatus: trackingStringPatch(trackingStringPtr(status)),
		NextRefreshAt:     trackingNextRefreshPatch(cadence, next),
	}
	if listingID != "" {
		upsert.PrimaryListingID = trackingStringPatch(trackingStringPtr(listingID))
	}
	if taskID != "" {
		upsert.LastRefreshTaskID = trackingStringPatch(trackingStringPtr(taskID))
	}
	if status == "completed" {
		upsert.LastRefreshAt = trackingStringPatch(trackingStringPtr(trackingISO(now)))
		upsert.LastRefreshError = repositories.StringPatch{Set: true, Value: nil}
	} else {
		upsert.LastRefreshError = trackingStringPatch(trackingStringPtr(errCode))
	}
	if existing == nil || existing.StartedAt == nil || strings.TrimSpace(*existing.StartedAt) == "" {
		upsert.StartedAt = trackingStringPatch(trackingStringPtr(trackingISO(now)))
	}
	if _, err := s.tracking.UpsertSettings(ctx, upsert, trackingISO(now)); err != nil {
		return internalError(err)
	}
	return nil
}

func (s *TrackingService) recordFailure(ctx context.Context, productID string, now time.Time, cadence string, taskID string) (TrackingRefreshResult, error) {
	message := trackingErrorStartFailed
	patch := repositories.TrackingSettingsUpsert{
		ProductID:         productID,
		Cadence:           &cadence,
		LastRefreshStatus: trackingStringPatch(trackingStringPtr("failed")),
		LastRefreshError:  trackingStringPatch(trackingStringPtr(message)),
		NextRefreshAt:     trackingNextRefreshPatch(cadence, trackingPlusMinutes(now, 30)),
	}
	if taskID != "" {
		patch.LastRefreshTaskID = trackingStringPatch(trackingStringPtr(taskID))
	}
	if _, err := s.tracking.UpsertSettings(ctx, patch, trackingISO(now)); err != nil {
		return TrackingRefreshResult{}, internalError(err)
	}
	return TrackingRefreshResult{Status: "failed", TaskID: taskID, Message: message}, nil
}

func (s *TrackingService) reconcile(ctx context.Context, now time.Time) error {
	running, err := s.tracking.ListRunningSettings(ctx)
	if err != nil {
		return err
	}
	nowISOValue := trackingISO(now)
	for _, settings := range running {
		setStatus := func(status, errCode string, retryAt time.Time) error {
			_, upsertErr := s.tracking.UpsertSettings(ctx, repositories.TrackingSettingsUpsert{
				ProductID:         settings.ProductID,
				LastRefreshStatus: trackingStringPatch(trackingStringPtr(status)),
				LastRefreshError:  trackingStringPatch(trackingStringPtr(errCode)),
				NextRefreshAt:     trackingNextRefreshPatch(settings.Cadence, retryAt),
			}, nowISOValue)
			return upsertErr
		}
		if settings.LastRefreshTaskID == nil || strings.TrimSpace(*settings.LastRefreshTaskID) == "" || s.enqueuer == nil {
			if err := setStatus("failed", trackingErrorTaskMissing, trackingPlusMinutes(now, 30)); err != nil {
				return err
			}
			continue
		}
		task, err := s.enqueuer.GetTask(ctx, *settings.LastRefreshTaskID)
		if err != nil {
			if errors.Is(err, taskengine.ErrTaskNotFound) || errors.Is(err, sql.ErrNoRows) {
				if upsertErr := setStatus("failed", trackingErrorTaskMissing, trackingPlusMinutes(now, 30)); upsertErr != nil {
					return upsertErr
				}
			}
			continue
		}
		if task == nil {
			if upsertErr := setStatus("failed", trackingErrorTaskMissing, trackingPlusMinutes(now, 30)); upsertErr != nil {
				return upsertErr
			}
			continue
		}
		switch {
		case task.Status == "waiting_for_browser":
			if err := setStatus("waiting_for_browser", trackingErrorExtensionDisconnected, trackingPlusMinutes(now, 15)); err != nil {
				return err
			}
		case trackingTaskTerminalFailure(task.Status):
			if err := setStatus("failed", trackingErrorTaskInterrupted, trackingPlusMinutes(now, 30)); err != nil {
				return err
			}
		case task.Status == taskengine.StatusCompleted || task.Status == "partial":
			completedAt := nowISOValue
			if task.CompletedAt != nil && strings.TrimSpace(*task.CompletedAt) != "" {
				completedAt = *task.CompletedAt
			}
			completedTime, parseErr := time.Parse(time.RFC3339, completedAt)
			if parseErr != nil {
				completedTime = now
			}
			var nextAt time.Time
			if next, ok := taskengine.NextCadenceAt(settings.Cadence, completedTime); ok {
				nextAt = next
			}
			_, upsertErr := s.tracking.UpsertSettings(ctx, repositories.TrackingSettingsUpsert{
				ProductID:         settings.ProductID,
				LastRefreshStatus: trackingStringPatch(trackingStringPtr("completed")),
				LastRefreshAt:     trackingStringPatch(trackingStringPtr(completedAt)),
				LastRefreshError:  repositories.StringPatch{Set: true, Value: nil},
				NextRefreshAt:     trackingNextRefreshPatch(settings.Cadence, nextAt),
			}, nowISOValue)
			if upsertErr != nil {
				return upsertErr
			}
		default:
			// Queued/running/unknown tasks: leave the row untouched.
		}
	}
	return nil
}

func (s *TrackingService) requireTracked(ctx context.Context, productID string) (*repositories.Product, error) {
	product, err := s.products.Get(ctx, productID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, invalidInput("PRODUCT_NOT_FOUND: product " + productID + " does not exist")
		}
		return nil, internalError(err)
	}
	if product.Decision != "watch" && product.Decision != "pursue" {
		return nil, invalidInput("TRACKING_NOT_TRACKED: product " + productID + " must be watch or pursue")
	}
	if product.Status == "archived" {
		return nil, invalidInput("TRACKING_ARCHIVED: product " + productID + " is archived")
	}
	return product, nil
}

func (s *TrackingService) buildTracked(ctx context.Context, summary repositories.ProductListRow, warnings *trackingWarningCollector) (*TrackedProduct, error) {
	if summary.Decision != "watch" && summary.Decision != "pursue" {
		return nil, nil
	}
	settings, err := s.tracking.GetSettings(ctx, summary.ID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	if errors.Is(err, sql.ErrNoRows) {
		settings = nil
	}
	cadence := "manual"
	if settings != nil && settings.Cadence != "" {
		cadence = settings.Cadence
	}
	listings, err := s.products.ListingsByProduct(ctx, summary.ID)
	if err != nil {
		return nil, err
	}
	var preferred *string
	if settings != nil {
		preferred = settings.PrimaryListingID
	}
	listing := trackingPickPrimaryListing(listings, preferred)
	var (
		latestObservation *TrackingObservation
		delta             *TrackingDelta
		observationCount  int
	)
	if listing != nil {
		observations, err := s.tracking.ListListingObservations(ctx, listing.ID)
		if err != nil {
			return nil, err
		}
		observationCount = len(observations)
		if len(observations) > 0 {
			latest := observations[len(observations)-1]
			latestObservation = &TrackingObservation{
				ObservedAt:  latest.ObservedAt,
				Price:       latest.Price,
				Currency:    latest.Currency,
				Rating:      latest.Rating,
				ReviewCount: latest.ReviewCount,
				StockStatus: latest.StockStatus,
			}
			if len(observations) > 1 {
				previous := observations[len(observations)-2]
				delta = trackingComputeDelta(previous, latest, warnings)
			}
		}
	} else {
		warnings.add("tracking_no_listing")
	}
	platforms := summary.Platforms
	if platforms == nil {
		platforms = make([]string, 0)
	}
	var primary *TrackingPrimaryListing
	if listing != nil {
		primary = &TrackingPrimaryListing{
			ID:         listing.ID,
			Title:      listing.Title,
			PlatformID: listing.PlatformID,
			URL:        listing.URL,
		}
	}
	state := TrackingState{Cadence: cadence}
	if listing != nil {
		state.PrimaryListingID = trackingStringPtr(listing.ID)
	}
	if settings != nil {
		state.StartedAt = settings.StartedAt
		state.LastRefreshAt = settings.LastRefreshAt
		state.NextRefreshAt = settings.NextRefreshAt
		state.LastRefreshStatus = settings.LastRefreshStatus
		state.LastRefreshError = settings.LastRefreshError
		state.LastRefreshTaskID = settings.LastRefreshTaskID
	}
	actions, err := s.deriveNextActions(ctx, summary.ID, summary.Decision, summary.ProfitMargin, settings)
	if err != nil {
		return nil, err
	}
	return &TrackedProduct{
		ProductID:         summary.ID,
		Name:              summary.CanonicalName,
		Decision:          summary.Decision,
		Platforms:         platforms,
		ListingCount:      summary.ListingCount,
		ThumbnailURL:      summary.ThumbnailURL,
		OpportunityScore:  summary.OpportunityScore,
		ProfitMargin:      summary.ProfitMargin,
		PrimaryListing:    primary,
		Tracking:          state,
		LatestObservation: latestObservation,
		ObservationCount:  observationCount,
		Delta:             delta,
		NextActions:       actions,
	}, nil
}

func (s *TrackingService) deriveNextActions(ctx context.Context, productID, decision string, profitMargin *float64, settings *repositories.TrackingSettings) ([]TrackingNextAction, error) {
	actions := make([]TrackingNextAction, 0)
	keywords, _, err := s.products.KeywordLinks(ctx, productID)
	if err != nil {
		return nil, err
	}
	if len(keywords) == 0 {
		actions = append(actions, TrackingNextAction{Code: "add_keywords"})
	}
	opportunities, _, err := s.products.OpportunityLinks(ctx, productID)
	if err != nil {
		return nil, err
	}
	if len(opportunities) == 0 {
		actions = append(actions, TrackingNextAction{Code: "link_opportunity"})
	}
	if profitMargin == nil {
		actions = append(actions, TrackingNextAction{Code: "calculate_profit"})
	}
	competitors, _, err := s.products.CompetitorLinks(ctx, productID)
	if err != nil {
		return nil, err
	}
	if len(competitors) == 0 {
		actions = append(actions, TrackingNextAction{Code: "confirm_competitors"})
	}
	if settings == nil || settings.LastRefreshAt == nil || *settings.LastRefreshAt == "" {
		actions = append(actions, TrackingNextAction{Code: "refresh_listing"})
	}
	if len(actions) == 0 && decision == "pursue" {
		actions = append(actions,
			TrackingNextAction{Code: "open_entry_strategy"},
			TrackingNextAction{Code: "open_report"},
		)
	}
	return actions, nil
}

func trackingComputeDelta(previous, current repositories.ProductListingObservation, warnings *trackingWarningCollector) *TrackingDelta {
	delta := &TrackingDelta{}
	if previous.Price != nil && current.Price != nil {
		prevCurrency := ""
		if previous.Currency != nil {
			prevCurrency = strings.ToUpper(strings.TrimSpace(*previous.Currency))
		}
		currCurrency := ""
		if current.Currency != nil {
			currCurrency = strings.ToUpper(strings.TrimSpace(*current.Currency))
		}
		if prevCurrency == "" || currCurrency == "" || prevCurrency != currCurrency {
			warnings.add("tracking_price_currency_mismatch")
		} else {
			diff := math.Round((*current.Price-*previous.Price)*100) / 100
			if diff != 0 {
				delta.Price = &TrackingPriceDelta{
					Previous: *previous.Price,
					Current:  *current.Price,
					Delta:    diff,
					Currency: currCurrency,
				}
			}
		}
	}
	if previous.Rating != nil && current.Rating != nil {
		diff := math.Round((*current.Rating-*previous.Rating)*10) / 10
		if diff != 0 {
			delta.Rating = &TrackingRatingDelta{
				Previous: *previous.Rating,
				Current:  *current.Rating,
				Delta:    diff,
			}
		}
	}
	if previous.ReviewCount != nil && current.ReviewCount != nil {
		diff := *current.ReviewCount - *previous.ReviewCount
		if diff != 0 {
			delta.ReviewCount = &TrackingReviewDelta{
				Previous: *previous.ReviewCount,
				Current:  *current.ReviewCount,
				Delta:    diff,
			}
		}
	}
	if delta.Price == nil && delta.Rating == nil && delta.ReviewCount == nil {
		return nil
	}
	return delta
}
