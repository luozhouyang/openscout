package collection

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/riverqueue/river"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ingestion"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

const (
	collectionStepPrefix    = "collect_marketplace:"
	normalizeStepName       = "normalize"
	persistStepName         = "persist"
	extensionTaskSeparator  = "::"
	defaultCollectionTimout = 5 * time.Minute
	isoLayout               = "2006-01-02T15:04:05.000Z"
)

var (
	// ErrExtensionDisconnected is returned when the browser extension is not
	// connected to the desktop channel for a collection dispatch.
	ErrExtensionDisconnected = errors.New("collection: browser extension is not connected")
	// ErrTaskTimedOut is returned when the extension accepts a collection task
	// but never reports a terminal event.
	ErrTaskTimedOut = errors.New("collection: timed out waiting for browser extension")
)

// Transport is the channel surface the collection runner needs.
type Transport interface {
	Send(v any) error
	Status() channel.ExtensionStatus
}

// Options configures a Runner.
type Options struct {
	DB        *sql.DB
	Engine    *taskengine.Engine
	Transport Transport
	Now       func() time.Time
	Timeout   time.Duration
	NewID     func(prefix string) string
}

// Runner executes marketplace collection tasks through the browser extension
// channel and persists returned chunks into the local database.
type Runner struct {
	db        *sql.DB
	engine    *taskengine.Engine
	repo      *repositories.Research
	transport Transport
	now       func() time.Time
	timeout   time.Duration
	newID     func(prefix string) string

	receiver  *ingestion.Receiver
	processor *ingestion.Processor

	mu       sync.Mutex
	waiters  map[string]*waiter
	ingestMu sync.Mutex
}

type waiter struct {
	events  chan taskEvent
	base    float64
	span    float64
	records int
	chunks  int
}

type taskEvent struct {
	kind    string
	errMsg  string
	errCode string
	failure json.RawMessage
}

type chunkStats struct {
	records int
	chunks  int
}

type researchTaskInput struct {
	Goal              string   `json:"goal"`
	Platforms         []string `json:"platforms"`
	Mode              string   `json:"mode"`
	URL               string   `json:"url"`
	MarketID          string   `json:"marketId"`
	MaxItems          int      `json:"maxItems,omitempty"`
	MaxPages          int      `json:"maxPages,omitempty"`
	ExpectedAuthState string   `json:"expectedAuthState,omitempty"`
	ClearAttention    bool     `json:"clearAttention,omitempty"`
	Checkpoint        string   `json:"checkpoint,omitempty"`
	LeaseMs           int      `json:"leaseMs,omitempty"`
}

type researchTaskPayload struct {
	Input     researchTaskInput `json:"input"`
	Platforms []string          `json:"platforms"`
}

type collectTaskPayload struct {
	TaskID            string `json:"taskId"`
	Platform          string `json:"platform"`
	Action            string `json:"action"`
	Query             string `json:"query,omitempty"`
	URL               string `json:"url"`
	MarketID          string `json:"marketId,omitempty"`
	ExpectedCurrency  string `json:"expectedCurrency,omitempty"`
	MaxItems          int    `json:"maxItems,omitempty"`
	MaxPages          int    `json:"maxPages,omitempty"`
	ExpectedAuthState string `json:"expectedAuthState,omitempty"`
	ClearAttention    bool   `json:"clearAttention,omitempty"`
	Checkpoint        string `json:"checkpoint,omitempty"`
	Mode              string `json:"mode,omitempty"`
	AttemptID         string `json:"attemptId,omitempty"`
	LeaseMs           int    `json:"leaseMs,omitempty"`
}

type collectionMarket struct {
	Currency     string
	EtsyPrefix   string
	AmazonDomain string
}

var collectionMarkets = map[string]collectionMarket{
	"US": {Currency: "USD", EtsyPrefix: "us-en", AmazonDomain: "amazon.com"},
	"UK": {Currency: "GBP", EtsyPrefix: "uk", AmazonDomain: "amazon.co.uk"},
	"GB": {Currency: "GBP", EtsyPrefix: "uk", AmazonDomain: "amazon.co.uk"},
	"DE": {Currency: "EUR", EtsyPrefix: "de", AmazonDomain: "amazon.de"},
	"FR": {Currency: "EUR", EtsyPrefix: "fr", AmazonDomain: "amazon.fr"},
	"CA": {Currency: "CAD", EtsyPrefix: "ca-en", AmazonDomain: "amazon.ca"},
	"AU": {Currency: "AUD", EtsyPrefix: "au", AmazonDomain: "amazon.com.au"},
	"SG": {Currency: "SGD", EtsyPrefix: "sg-en", AmazonDomain: "amazon.sg"},
}

func normalizeCollectionMarket(marketID string) (string, collectionMarket) {
	normalized := strings.ToUpper(strings.TrimSpace(marketID))
	if spec, ok := collectionMarkets[normalized]; ok {
		return normalized, spec
	}
	return "US", collectionMarkets["US"]
}

type collectResultPayload struct {
	TaskID         string            `json:"taskId"`
	Platform       string            `json:"platform"`
	Action         string            `json:"action,omitempty"`
	PageURL        string            `json:"pageUrl"`
	Records        []json.RawMessage `json:"records"`
	ExtractedAt    string            `json:"extractedAt"`
	Warnings       []string          `json:"warnings"`
	PageIndex      *int              `json:"pageIndex,omitempty"`
	ChunkIndex     *int              `json:"chunkIndex,omitempty"`
	TotalChunks    *int              `json:"totalChunks,omitempty"`
	AuthState      string            `json:"authState,omitempty"`
	NextCheckpoint string            `json:"nextCheckpoint,omitempty"`
}

type collectResultAckPayload struct {
	TaskID      string `json:"taskId"`
	PageIndex   int    `json:"pageIndex"`
	ChunkIndex  int    `json:"chunkIndex"`
	ProcessedAt string `json:"processedAt"`
}

type taskEventPayload struct {
	TaskID     string          `json:"taskId"`
	Error      string          `json:"error"`
	ErrorCode  string          `json:"errorCode"`
	Failure    json.RawMessage `json:"failure"`
	Progress   float64         `json:"progress"`
	AcceptedAt string          `json:"acceptedAt"`
}

// NewRunner creates a collection runner.
func NewRunner(opts Options) *Runner {
	r := &Runner{
		db:        opts.DB,
		engine:    opts.Engine,
		repo:      repositories.NewResearch(opts.DB),
		transport: opts.Transport,
		now:       opts.Now,
		timeout:   opts.Timeout,
		newID:     opts.NewID,
		waiters:   make(map[string]*waiter),
	}
	if r.engine != nil && r.db == nil {
		r.db = r.engine.DB()
		r.repo = repositories.NewResearch(r.db)
	}
	if r.now == nil {
		r.now = time.Now
	}
	if r.timeout <= 0 {
		r.timeout = defaultCollectionTimout
	}
	if r.newID == nil {
		r.newID = defaultNewID
	}
	if r.db != nil {
		var enqueue ingestion.EnqueueFunc
		if r.engine != nil {
			enqueue = func(ctx context.Context, tx *sql.Tx, batch ingestion.EnqueuedBatch) error {
				_, err := r.engine.InsertTx(ctx, tx, taskengine.CollectionIngestJobArgs{
					BatchID:     batch.BatchID,
					TaskID:      batch.TaskID,
					AttemptID:   batch.AttemptID,
					ExecutionID: batch.ExecutionID,
				}, &river.InsertOpts{
					Queue:       river.QueueDefault,
					MaxAttempts: 10,
					ScheduledAt: time.Now().UTC().Add(100 * time.Millisecond),
				})
				return err
			}
		}
		validation := ingestion.DefaultValidationOptions()
		// Session compatibility batches may carry up to 100 records
		// (packages/contracts SessionCollectPayloadSchema).
		validation.MaxRecords = 100
		r.receiver = ingestion.NewReceiver(ingestion.ReceiverOptions{
			DB:         r.db,
			Now:        r.now,
			NewID:      r.newID,
			EnqueueTx:  enqueue,
			Validation: validation,
		})
		r.processor = ingestion.NewProcessor(ingestion.ProcessorOptions{
			DB:    r.db,
			Now:   r.now,
			NewID: r.newID,
		})
	}
	return r
}

// SetTransport updates the channel transport after the server is created.
func (r *Runner) SetTransport(transport Transport) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.transport = transport
	r.mu.Unlock()
}

func (r *Runner) transportSnapshot() Transport {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.transport
}

func defaultNewID(prefix string) string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

func (r *Runner) timestamp() string {
	return r.now().UTC().Format(isoLayout)
}

func extensionTaskID(taskID, platform string) string {
	return taskID + extensionTaskSeparator + platform
}

func researchTaskIDOf(extensionTask string) string {
	index := strings.LastIndex(extensionTask, extensionTaskSeparator)
	if index > 0 {
		return extensionTask[:index]
	}
	return extensionTask
}

func platformOfExtensionTask(extensionTask string) string {
	index := strings.LastIndex(extensionTask, extensionTaskSeparator)
	if index > 0 && index+len(extensionTaskSeparator) < len(extensionTask) {
		return extensionTask[index+len(extensionTaskSeparator):]
	}
	return "unknown"
}

func searchURLFor(platform, goal string, market collectionMarket) string {
	query := url.QueryEscape(strings.TrimSpace(goal))
	switch strings.ToLower(strings.TrimSpace(platform)) {
	case "etsy":
		return "https://www.etsy.com/" + market.EtsyPrefix + "/search?q=" + query
	case "temu":
		return "https://www.temu.com/search_result.html?search_key=" + query
	case "amazon":
		return "https://www." + market.AmazonDomain + "/s?k=" + query
	default:
		return "https://www." + strings.ToLower(platform) + ".com/search?q=" + query
	}
}

func marketplaceURLFor(platform, rawURL string, market collectionMarket) string {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" || strings.ToLower(strings.TrimSpace(platform)) != "amazon" {
		return trimmed
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || !strings.Contains(strings.ToLower(parsed.Hostname()), "amazon.") {
		return trimmed
	}
	parsed.Host = "www." + market.AmazonDomain
	return parsed.String()
}

func buildCollectTask(
	taskID string,
	platform string,
	input researchTaskPayload,
	attemptID string,
) (collectTaskPayload, error) {
	marketID, market := normalizeCollectionMarket(input.Input.MarketID)
	action := "search"
	query := ""
	targetURL := strings.TrimSpace(input.Input.URL)
	switch strings.TrimSpace(input.Input.Mode) {
	case "reviews":
		action = "reviews"
		targetURL = marketplaceURLFor(platform, targetURL, market)
	case "link":
		action = "listing_detail"
		targetURL = marketplaceURLFor(platform, targetURL, market)
	default:
		action = "search"
		query = strings.TrimSpace(input.Input.Goal)
		targetURL = searchURLFor(platform, query, market)
	}
	if action != "search" && targetURL == "" {
		return collectTaskPayload{}, fmt.Errorf("collection: %s mode requires a url", action)
	}
	return collectTaskPayload{
		TaskID:            extensionTaskID(taskID, platform),
		Platform:          platform,
		Action:            action,
		Query:             query,
		URL:               targetURL,
		MarketID:          marketID,
		ExpectedCurrency:  market.Currency,
		MaxItems:          input.Input.MaxItems,
		MaxPages:          input.Input.MaxPages,
		ExpectedAuthState: input.Input.ExpectedAuthState,
		ClearAttention:    input.Input.ClearAttention,
		Checkpoint:        input.Input.Checkpoint,
		Mode:              "start",
		AttemptID:         attemptID,
		LeaseMs:           input.Input.LeaseMs,
	}, nil
}

func newEnvelope(eventType, correlationID string, payload any) (channel.MessageEnvelope, error) {
	data, err := json.Marshal(payload)
	if err != nil {
		return channel.MessageEnvelope{}, fmt.Errorf("collection: encode %s payload: %w", eventType, err)
	}
	return channel.MessageEnvelope{
		ID:            defaultNewID("env"),
		Version:       "1",
		Type:          eventType,
		Timestamp:     time.Now().UTC().Format(time.RFC3339),
		Source:        "desktop",
		Target:        "extension",
		CorrelationID: correlationID,
		Data:          data,
	}, nil
}

// RefreshListing dispatches one listing detail collection for a tracking task,
// waits for its terminal event, and returns the extension outcome. Results are
// persisted through HandleCollectResult or the v2 result.batch receiver.
func (r *Runner) RefreshListing(ctx context.Context, taskID, platform, listingURL string) error {
	if r == nil || r.db == nil || r.repo == nil {
		return errors.New("collection: database is not configured")
	}
	platform = strings.ToLower(strings.TrimSpace(platform))
	listingURL = strings.TrimSpace(listingURL)
	if platform == "" || listingURL == "" {
		return errors.New("collection: listing refresh requires platform and url")
	}
	if !r.isExtensionConnected() {
		return ErrExtensionDisconnected
	}
	attemptID, err := r.repo.EnsureAttempt(ctx, taskID)
	if err != nil {
		return fmt.Errorf("collection: ensure refresh attempt: %w", err)
	}
	extTaskID := extensionTaskID(taskID, platform)
	payload := collectTaskPayload{
		TaskID: extTaskID, Platform: platform, Action: "listing_detail",
		URL: listingURL, Mode: "start", AttemptID: attemptID,
	}
	transport := r.transportSnapshot()
	if transport == nil {
		return ErrExtensionDisconnected
	}
	// v2 dispatch envelopes carry an execution id that later result.batch
	// messages reference. Create a real execution row only on the v2 path so
	// the v1 collect.task path keeps its existing behavior.
	executionID := ""
	if transportSupportsFeature(transport, channel.FeatureTaskExecutionV2) {
		executionID, err = r.repo.StartExecution(ctx, taskID, attemptID, platform,
			"collection", payload.Action, "dispatched", r.timestamp())
		if err != nil {
			return fmt.Errorf("collection: start refresh execution: %w", err)
		}
	}
	w := r.registerWaiter(extTaskID, 0, 1)
	defer r.unregisterWaiter(extTaskID)
	if err := r.sendCollectTask(transport, payload, executionID, ""); err != nil {
		if executionID != "" {
			_ = r.repo.FinishExecution(ctx, executionID, "failed", "DISPATCH_FAILED", err.Error(), r.timestamp())
		}
		return fmt.Errorf("collection: dispatch refresh: %w", err)
	}
	outcome, _ := r.waitForOutcome(ctx, w)
	if outcome.kind != "completed" {
		message := outcome.errMsg
		if message == "" {
			message = "extension listing refresh failed"
		}
		if executionID != "" {
			code := outcome.errCode
			if code == "" {
				code = "EXTENSION_FAILED"
			}
			status := "failed"
			if strings.EqualFold(code, "CANCELLED") {
				status = "cancelled"
			}
			_ = r.repo.FinishExecution(ctx, executionID, status, code, message, r.timestamp())
		}
		return errors.New(message)
	}
	if executionID != "" {
		_ = r.repo.FinishExecution(ctx, executionID, "completed", "", "", r.timestamp())
	}
	return nil
}

func (r *Runner) isExtensionConnected() bool {
	transport := r.transportSnapshot()
	if transport == nil {
		return false
	}
	status := transport.Status()
	return status.Connected
}

// RunCollection is the taskengine Collection handler. It dispatches one
// extension task per platform, waits for the terminal event, ingests result
// chunks as they arrive, and completes the normalize/persist step markers.
func (r *Runner) RunCollection(ctx context.Context, args taskengine.CollectionJobArgs) error {
	if r == nil || r.db == nil || r.repo == nil {
		return errors.New("collection: database is not configured")
	}
	task, err := r.repo.GetResearchTask(ctx, args.TaskID)
	if err != nil {
		return fmt.Errorf("collection: load task %s: %w", args.TaskID, err)
	}
	var payload researchTaskPayload
	if err := json.Unmarshal([]byte(task.PayloadJSON), &payload); err != nil {
		return fmt.Errorf("collection: decode task payload: %w", err)
	}
	platforms := payload.Input.Platforms
	if len(platforms) == 0 {
		platforms = payload.Platforms
	}
	if len(platforms) == 0 {
		return errors.New("collection: task has no platforms")
	}
	steps, err := r.repo.ListSteps(ctx, args.TaskID)
	if err != nil {
		return fmt.Errorf("collection: list steps: %w", err)
	}
	stepByName := make(map[string]*repositories.ResearchTaskStepRecord, len(steps))
	for i := range steps {
		stepByName[steps[i].Name] = &steps[i]
	}

	attemptID, err := r.repo.EnsureAttempt(ctx, args.TaskID)
	if err != nil {
		return fmt.Errorf("collection: ensure task attempt: %w", err)
	}

	totalUnits := len(platforms) + 2
	completedUnits := 0
	totalRecords := 0

	for _, platform := range platforms {
		stepName := collectionStepPrefix + platform
		step := stepByName[stepName]
		if step == nil {
			return fmt.Errorf("collection: missing step %s", stepName)
		}
		if step.Status == "completed" {
			completedUnits++
			continue
		}
		collectTask, buildErr := buildCollectTask(args.TaskID, platform, payload, attemptID)
		if buildErr != nil {
			r.markStepFailed(ctx, step, buildErr.Error(), "INVALID_TASK", nil)
			return buildErr
		}
		if task.AttemptCount > 1 || step.Status == "failed" {
			collectTask.Mode = "rerun"
		}
		executionID, execErr := r.repo.StartExecution(ctx, args.TaskID, attemptID, platform,
			"collection", collectTask.Action, "dispatched", r.timestamp())
		if execErr != nil {
			r.markStepFailed(ctx, step, execErr.Error(), "EXECUTION_FAILED", nil)
			return fmt.Errorf("collection: start execution for %s: %w", platform, execErr)
		}
		step.ExecutionID = executionID
		if !r.isExtensionConnected() {
			_ = r.repo.FinishExecution(ctx, executionID, "failed", "EXTENSION_DISCONNECTED",
				ErrExtensionDisconnected.Error(), r.timestamp())
			r.markStepFailed(ctx, step, ErrExtensionDisconnected.Error(), "EXTENSION_DISCONNECTED", nil)
			r.addEvent(ctx, args.TaskID, "error", "failed", ErrExtensionDisconnected.Error(), stepName, "EXTENSION_DISCONNECTED", nil, "", nil)
			return ErrExtensionDisconnected
		}

		r.markStepRunning(ctx, step, map[string]any{
			"platform": platform,
			"goal":     payload.Input.Goal,
		})
		progress := float64(completedUnits) / float64(totalUnits)
		_ = r.engine.UpdateTaskProgress(ctx, args.TaskID, progress, stepName, "Collecting "+platform)

		w := r.registerWaiter(collectTask.TaskID, float64(completedUnits), 1/float64(totalUnits))
		transport := r.transportSnapshot()
		if transport == nil {
			r.unregisterWaiter(collectTask.TaskID)
			_ = r.repo.FinishExecution(ctx, executionID, "failed", "EXTENSION_DISCONNECTED", ErrExtensionDisconnected.Error(), r.timestamp())
			r.markStepFailed(ctx, step, ErrExtensionDisconnected.Error(), "EXTENSION_DISCONNECTED", nil)
			return ErrExtensionDisconnected
		}
		if sendErr := r.sendCollectTask(transport, collectTask, executionID, payload.Input.Goal); sendErr != nil {
			r.unregisterWaiter(collectTask.TaskID)
			_ = r.repo.FinishExecution(ctx, executionID, "failed", "DISPATCH_FAILED", sendErr.Error(), r.timestamp())
			r.markStepFailed(ctx, step, sendErr.Error(), "DISPATCH_FAILED", nil)
			return fmt.Errorf("collection: dispatch %s: %w", platform, sendErr)
		}

		outcome, stats := r.waitForOutcome(ctx, w)
		r.unregisterWaiter(collectTask.TaskID)
		if outcome.kind != "completed" {
			message := outcome.errMsg
			if message == "" {
				message = "browser extension task failed"
			}
			code := outcome.errCode
			if code == "" {
				code = "EXTENSION_FAILED"
			}
			execStatus := "failed"
			if strings.EqualFold(code, "CANCELLED") {
				execStatus = "cancelled"
			}
			_ = r.repo.FinishExecution(ctx, executionID, execStatus, code, message, r.timestamp())
			r.markStepFailed(ctx, step, message, code, outcome.failure)
			err := fmt.Errorf("collection: %s: %s", platform, message)
			if userCode, needsUser := needsUserFailure(code, outcome.failure); needsUser {
				r.addEvent(ctx, args.TaskID, "error", "blocked", message,
					stepName, userCode, nil, payload.Input.URL, map[string]any{
						"platform": platform,
						"code":     userCode,
					})
				return taskengine.NeedsUser(err, userCode, outcome.failure)
			}
			if permanentExtensionFailure(code) {
				return taskengine.Permanent(err)
			}
			return err
		}

		_ = r.repo.FinishExecution(ctx, executionID, "completed", "", "", r.timestamp())
		r.markStepCompleted(ctx, step, map[string]any{
			"platform": platform,
			"records":  stats.records,
			"chunks":   stats.chunks,
		})
		r.addEvent(ctx, args.TaskID, "info", "progress",
			fmt.Sprintf("Collected %d records for %s", stats.records, platform),
			stepName, "", nil, "", map[string]any{"platform": platform, "records": stats.records})
		totalRecords += stats.records
		completedUnits++
		_ = r.engine.UpdateTaskProgress(ctx, args.TaskID,
			float64(completedUnits)/float64(totalUnits), stepName,
			fmt.Sprintf("Collected %d records for %s", stats.records, platform))
	}

	for _, name := range []string{normalizeStepName, persistStepName} {
		step := stepByName[name]
		if step == nil {
			return fmt.Errorf("collection: missing step %s", name)
		}
		if step.Status == "completed" {
			completedUnits++
			continue
		}
		r.markStepRunning(ctx, step, nil)
		_ = r.engine.UpdateTaskProgress(ctx, args.TaskID,
			float64(completedUnits)/float64(totalUnits), name, "Running "+name)
		r.markStepCompleted(ctx, step, map[string]any{
			"platforms": platforms,
			"records":   totalRecords,
		})
		completedUnits++
	}

	r.addEvent(ctx, args.TaskID, "info", "completed",
		fmt.Sprintf("Collection completed with %d records", totalRecords),
		"completed", "", nil, "", map[string]any{"records": totalRecords, "platforms": platforms})
	_ = r.engine.UpdateTaskProgress(ctx, args.TaskID, 1, "completed",
		fmt.Sprintf("Collection completed with %d records", totalRecords))
	return nil
}

func needsUserFailure(code string, failure json.RawMessage) (string, bool) {
	upper := strings.ToUpper(strings.TrimSpace(code))
	switch upper {
	case "CAPTCHA", "FORBIDDEN", "BLOCKED", "LOGIN_REQUIRED", "AUTH_STATE_MISMATCH":
		return upper, true
	}
	if len(failure) == 0 || !json.Valid(failure) {
		return "", false
	}
	var parsed struct {
		Kind string `json:"kind"`
		Code string `json:"code"`
	}
	if err := json.Unmarshal(failure, &parsed); err != nil {
		return "", false
	}
	if strings.TrimSpace(parsed.Kind) != "needs_user" && parsed.Kind != "needsUser" {
		return "", false
	}
	normalized := strings.ToUpper(strings.TrimSpace(parsed.Code))
	if normalized == "" {
		normalized = upper
	}
	if normalized == "" {
		normalized = "NEEDS_USER"
	}
	return normalized, true
}

func permanentExtensionFailure(code string) bool {
	switch strings.ToUpper(strings.TrimSpace(code)) {
	case "MARKET_MISMATCH", "MARKET_UNVERIFIED", "INVALID_INPUT", "INVALID_DATA",
		"UNSUPPORTED_PAGE", "UNSUPPORTED", "PLATFORM_DISABLED", "NOT_IMPLEMENTED":
		return true
	default:
		return false
	}
}

func (r *Runner) registerWaiter(extensionTask string, base, span float64) *waiter {
	w := &waiter{events: make(chan taskEvent, 4), base: base, span: span}
	r.mu.Lock()
	r.waiters[extensionTask] = w
	r.mu.Unlock()
	return w
}

func (r *Runner) unregisterWaiter(extensionTask string) {
	r.mu.Lock()
	delete(r.waiters, extensionTask)
	r.mu.Unlock()
}

func (r *Runner) lookupWaiter(extensionTask string) *waiter {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.waiters[extensionTask]
}

func (r *Runner) waitForOutcome(ctx context.Context, w *waiter) (taskEvent, chunkStats) {
	timer := time.NewTimer(r.timeout)
	defer timer.Stop()
	stats := func() chunkStats {
		r.mu.Lock()
		defer r.mu.Unlock()
		return chunkStats{records: w.records, chunks: w.chunks}
	}
	select {
	case outcome := <-w.events:
		return outcome, stats()
	case <-ctx.Done():
		return taskEvent{kind: "failed", errMsg: ctx.Err().Error(), errCode: "CANCELLED"}, stats()
	case <-timer.C:
		return taskEvent{
			kind:    "failed",
			errMsg:  ErrTaskTimedOut.Error(),
			errCode: "EXTENSION_TIMEOUT",
		}, stats()
	}
}

func (r *Runner) markStepRunning(ctx context.Context, step *repositories.ResearchTaskStepRecord, input any) {
	now := r.timestamp()
	step.Status = "running"
	step.StartedAt = &now
	step.CompletedAt = nil
	step.Error = nil
	step.ErrorCode = nil
	step.FailureJSON = nil
	if input != nil {
		if raw, err := json.Marshal(input); err == nil {
			s := string(raw)
			step.InputJSON = &s
		}
	}
	_ = r.repo.UpdateStep(ctx, *step)
	_ = r.engine.EmitResearchTaskUpdated(ctx, step.TaskID)
}

func (r *Runner) markStepCompleted(ctx context.Context, step *repositories.ResearchTaskStepRecord, output any) {
	now := r.timestamp()
	step.Status = "completed"
	step.CompletedAt = &now
	step.Error = nil
	step.ErrorCode = nil
	step.FailureJSON = nil
	if output != nil {
		if raw, err := json.Marshal(output); err == nil {
			s := string(raw)
			step.OutputJSON = &s
		}
	}
	_ = r.repo.UpdateStep(ctx, *step)
	_ = r.engine.EmitResearchTaskUpdated(ctx, step.TaskID)
}

func (r *Runner) markStepFailed(
	ctx context.Context,
	step *repositories.ResearchTaskStepRecord,
	message string,
	code string,
	failure json.RawMessage,
) {
	now := r.timestamp()
	step.Status = "failed"
	step.CompletedAt = &now
	step.Error = &message
	if code != "" {
		step.ErrorCode = &code
	}
	if len(failure) > 0 && json.Valid(failure) {
		s := string(failure)
		step.FailureJSON = &s
	} else {
		raw, _ := json.Marshal(map[string]any{
			"error": message,
			"code":  code,
			"at":    now,
		})
		s := string(raw)
		step.FailureJSON = &s
	}
	_ = r.repo.UpdateStep(ctx, *step)
	_ = r.engine.EmitResearchTaskUpdated(ctx, step.TaskID)
}

func (r *Runner) addEvent(
	ctx context.Context,
	taskID string,
	level string,
	eventType string,
	message string,
	stage string,
	code string,
	pageIndex *int,
	pageURL string,
	data any,
) {
	if r.engine == nil {
		return
	}
	if message == "" {
		message = eventType
	}
	attemptID, executionID := "", ""
	if r.repo != nil {
		platform := ""
		if strings.HasPrefix(stage, collectionStepPrefix) {
			platform = strings.TrimPrefix(stage, collectionStepPrefix)
		}
		if a, e, err := r.repo.LatestExecution(ctx, taskID, platform); err == nil {
			attemptID, executionID = a, e
		}
	}
	_, _ = r.engine.AddTaskEvent(ctx, taskengine.AddTaskEventInput{
		TaskID:      taskID,
		AttemptID:   attemptID,
		ExecutionID: executionID,
		Level:       level,
		Type:        eventType,
		Code:        code,
		Message:     message,
		Stage:       stage,
		PageIndex:   pageIndex,
		URL:         pageURL,
		Data:        data,
	})
}

// HandleCollectResult ingests one collect.result envelope, persists the raw
// chunk and normalized rows transactionally, acknowledges the chunk, and
// updates the waiting task's record counters.
func (r *Runner) HandleCollectResult(ctx context.Context, env channel.MessageEnvelope) error {
	var payload collectResultPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		return fmt.Errorf("collection: decode collect.result: %w", err)
	}
	payload.TaskID = strings.TrimSpace(payload.TaskID)
	payload.Platform = strings.TrimSpace(payload.Platform)
	if payload.TaskID == "" {
		return errors.New("collection: collect.result is missing taskId")
	}
	if payload.Platform == "" {
		return errors.New("collection: collect.result is missing platform")
	}
	if strings.TrimSpace(payload.ExtractedAt) == "" {
		payload.ExtractedAt = r.timestamp()
	}
	pageIndex := 0
	if payload.PageIndex != nil {
		pageIndex = *payload.PageIndex
	}
	chunkIndex := 0
	if payload.ChunkIndex != nil {
		chunkIndex = *payload.ChunkIndex
	}

	ingested, receipt, processErr, receiveErr := r.ingestResult(ctx, payload, ingestParams{
		pageIndex:  pageIndex,
		chunkIndex: chunkIndex,
	})
	if receiveErr != nil {
		return receiveErr
	}
	batchID := ""
	duplicate := false
	if receipt != nil {
		batchID = receipt.BatchID
		duplicate = receipt.Duplicate
	}
	if transport := r.transportSnapshot(); transport != nil {
		ack := collectResultAckPayload{
			TaskID:      payload.TaskID,
			PageIndex:   pageIndex,
			ChunkIndex:  chunkIndex,
			ProcessedAt: r.timestamp(),
		}
		if ackEnv, ackErr := newEnvelope("collect.result.ack", payload.TaskID, ack); ackErr == nil {
			if sendErr := transport.Send(ackEnv); sendErr == nil && batchID != "" {
				_, _ = r.db.ExecContext(ctx,
					`UPDATE collection_result_batches SET acked_at = ? WHERE id = ?`, r.timestamp(), batchID)
			}
		}
	}
	if processErr != nil &&
		!errors.Is(processErr, ingestion.ErrRetryPending) &&
		!errors.Is(processErr, ingestion.ErrDeadLetter) &&
		!errors.Is(processErr, ingestion.ErrBatchLeaseHeld) {
		return processErr
	}
	if !duplicate {
		r.recordIngestedChunk(ctx, payload, pageIndex, chunkIndex, ingested)
	}
	return nil
}

// recordIngestedChunk updates the waiting task counters and emits the
// page_committed event for one newly ingested result chunk.
func (r *Runner) recordIngestedChunk(
	ctx context.Context,
	payload collectResultPayload,
	pageIndex int,
	chunkIndex int,
	ingested int,
) {
	r.mu.Lock()
	if w := r.waiters[payload.TaskID]; w != nil {
		w.records += ingested
		w.chunks++
	}
	r.mu.Unlock()

	researchTaskID := researchTaskIDOf(payload.TaskID)
	pageIdx := pageIndex
	r.addEvent(ctx, researchTaskID, "info", "page_committed",
		fmt.Sprintf("Committed %d records for %s", ingested, payload.Platform),
		collectionStepPrefix+payload.Platform, "", &pageIdx, payload.PageURL,
		map[string]any{
			"platform":   payload.Platform,
			"pageIndex":  pageIndex,
			"chunkIndex": chunkIndex,
			"records":    ingested,
		})
}

// HandleTaskEvent handles task.accepted/progress/heartbeat/result/completed/
// failed envelopes from the browser extension.
func (r *Runner) HandleTaskEvent(ctx context.Context, env channel.MessageEnvelope) error {
	var payload taskEventPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		return fmt.Errorf("collection: decode %s: %w", env.Type, err)
	}
	payload.TaskID = strings.TrimSpace(payload.TaskID)
	if payload.TaskID == "" {
		return fmt.Errorf("collection: %s is missing taskId", env.Type)
	}
	researchTaskID := researchTaskIDOf(payload.TaskID)
	platform := platformOfExtensionTask(payload.TaskID)

	switch env.Type {
	case "task.accepted":
		r.addEvent(ctx, researchTaskID, "info", "accepted", "Task accepted by browser extension", "accepted", "", nil, "", nil)
	case "task.progress":
		if w := r.lookupWaiter(payload.TaskID); w != nil {
			progress := payload.Progress
			if progress < 0 {
				progress = 0
			}
			if progress > 1 {
				progress = 1
			}
			r.mu.Lock()
			base, span := w.base, w.span
			r.mu.Unlock()
			overall := base + progress*span
			if overall > 1 {
				overall = 1
			}
			_ = r.engine.UpdateTaskProgress(ctx, researchTaskID, overall,
				collectionStepPrefix+platform, fmt.Sprintf("Collecting %s", platform))
		}
	case "task.heartbeat", "task.result":
		// Liveness and result reference events do not change task state.
	case "task.completed":
		if w := r.lookupWaiter(payload.TaskID); w != nil {
			select {
			case w.events <- taskEvent{kind: "completed"}:
			default:
			}
		}
	case "task.failed":
		message := strings.TrimSpace(payload.Error)
		if message == "" {
			message = "browser extension task failed"
		}
		code := strings.TrimSpace(payload.ErrorCode)
		if code == "" {
			code = "EXTENSION_FAILED"
		}
		r.addEvent(ctx, researchTaskID, "error", "failed", message,
			collectionStepPrefix+platform, code, nil, "", map[string]any{
				"taskId": payload.TaskID,
				"code":   code,
			})
		if w := r.lookupWaiter(payload.TaskID); w != nil {
			var failure json.RawMessage
			if len(payload.Failure) > 0 && json.Valid(payload.Failure) {
				failure = payload.Failure
			}
			select {
			case w.events <- taskEvent{
				kind:    "failed",
				errMsg:  message,
				errCode: code,
				failure: failure,
			}:
			default:
			}
		}
	default:
		return nil
	}
	return nil
}

// HandleCollectionIngest is the taskengine collection.ingest worker handler.
// The processor owns batch state, leases and retries; this handler only maps
// the terminal dead-letter state to a successful River job completion.
func (r *Runner) HandleCollectionIngest(ctx context.Context, args taskengine.CollectionIngestJobArgs) error {
	if r == nil || r.processor == nil {
		return errors.New("collection: ingestion processor is not configured")
	}
	_, err := r.processor.ProcessBatch(ctx, args.BatchID)
	if errors.Is(err, ingestion.ErrDeadLetter) {
		return nil
	}
	return err
}

func resultCollectorType(payload collectResultPayload) string {
	if strings.TrimSpace(payload.Action) != "" {
		return strings.TrimSpace(payload.Action)
	}
	return "extension"
}

func resultIsFinal(payload collectResultPayload, chunkIndex int) bool {
	if payload.TotalChunks != nil && *payload.TotalChunks > 0 && chunkIndex >= *payload.TotalChunks-1 {
		return true
	}
	return false
}

type ingestParams struct {
	pageIndex      int
	chunkIndex     int
	batchID        string
	researchTaskID string
	attemptID      string
	executionID    string
	collectorType  string
	schemaVersion  int
	collectedAt    string
	totalChunks    *int
	isFinal        *bool
	payload        []byte
}

func (r *Runner) ingestResult(
	ctx context.Context,
	payload collectResultPayload,
	params ingestParams,
) (int, *ingestion.BatchReceiveResult, error, error) {
	r.ingestMu.Lock()
	defer r.ingestMu.Unlock()
	if r.receiver == nil || r.processor == nil {
		return 0, nil, nil, errors.New("collection: ingestion pipeline is not configured")
	}

	rawPayload := params.payload
	if len(rawPayload) == 0 {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return 0, nil, nil, fmt.Errorf("collection: encode chunk: %w", err)
		}
		rawPayload = encoded
	}
	researchTaskID := strings.TrimSpace(params.researchTaskID)
	if researchTaskID == "" {
		researchTaskID = researchTaskIDOf(payload.TaskID)
	}
	attemptID := strings.TrimSpace(params.attemptID)
	executionID := strings.TrimSpace(params.executionID)
	if attemptID == "" || executionID == "" {
		var err error
		attemptID, executionID, err = r.repo.EnsureCollectionExecution(ctx, researchTaskID, payload.Platform)
		if err != nil {
			return 0, nil, nil, fmt.Errorf("collection: ensure execution context: %w", err)
		}
	}
	collectorType := strings.TrimSpace(params.collectorType)
	if collectorType == "" {
		collectorType = resultCollectorType(payload)
	}
	schemaVersion := params.schemaVersion
	if schemaVersion <= 0 {
		schemaVersion = 1
	}
	isFinal := resultIsFinal(payload, params.chunkIndex)
	if params.isFinal != nil {
		isFinal = *params.isFinal
	}
	collectedAt := strings.TrimSpace(params.collectedAt)
	if collectedAt == "" {
		collectedAt = payload.ExtractedAt
	}
	batch := ingestion.ResultBatch{
		ID:            strings.TrimSpace(params.batchID),
		TaskID:        researchTaskID,
		AttemptID:     attemptID,
		ExecutionID:   executionID,
		Platform:      payload.Platform,
		CollectorType: collectorType,
		Action:        strings.TrimSpace(payload.Action),
		PageIndex:     params.pageIndex,
		ChunkIndex:    params.chunkIndex,
		SchemaVersion: schemaVersion,
		Records:       payload.Records,
		PageURL:       payload.PageURL,
		ExtractedAt:   payload.ExtractedAt,
		CollectedAt:   collectedAt,
		AuthState:     payload.AuthState,
		Warnings:      payload.Warnings,
		IsFinal:       isFinal,
		TotalChunks:   params.totalChunks,
		Payload:       rawPayload,
	}
	receipt, err := r.receiver.Receive(ctx, batch)
	if err != nil {
		return 0, nil, nil, err
	}
	if receipt.Duplicate {
		return 0, receipt, nil, nil
	}
	result, processErr := r.processor.ProcessBatch(ctx, receipt.BatchID)
	ingested := 0
	if result != nil {
		ingested = result.SuccessCount
	}
	if processErr != nil {
		return ingested, receipt, processErr, nil
	}
	return ingested, receipt, nil, nil
}
