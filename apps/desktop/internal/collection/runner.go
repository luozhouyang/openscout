package collection

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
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

type researchTaskPayload struct {
	Input struct {
		Goal      string   `json:"goal"`
		Platforms []string `json:"platforms"`
		Mode      string   `json:"mode"`
		URL       string   `json:"url"`
		MarketID  string   `json:"marketId"`
	} `json:"input"`
	Platforms []string `json:"platforms"`
}

type collectTaskPayload struct {
	TaskID           string `json:"taskId"`
	Platform         string `json:"platform"`
	Action           string `json:"action"`
	Query            string `json:"query,omitempty"`
	URL              string `json:"url"`
	MarketID         string `json:"marketId,omitempty"`
	ExpectedCurrency string `json:"expectedCurrency,omitempty"`
	Mode             string `json:"mode,omitempty"`
	AttemptID        string `json:"attemptId,omitempty"`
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
	TaskID      string           `json:"taskId"`
	Platform    string           `json:"platform"`
	Action      string           `json:"action,omitempty"`
	PageURL     string           `json:"pageUrl"`
	Records     []map[string]any `json:"records"`
	ExtractedAt string           `json:"extractedAt"`
	Warnings    []string         `json:"warnings"`
	PageIndex   *int             `json:"pageIndex,omitempty"`
	ChunkIndex  *int             `json:"chunkIndex,omitempty"`
	TotalChunks *int             `json:"totalChunks,omitempty"`
	AuthState   string           `json:"authState,omitempty"`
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
		TaskID:           extensionTaskID(taskID, platform),
		Platform:         platform,
		Action:           action,
		Query:            query,
		URL:              targetURL,
		MarketID:         marketID,
		ExpectedCurrency: market.Currency,
		Mode:             "start",
		AttemptID:        attemptID,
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

	totalUnits := len(platforms) + 2
	completedUnits := 0
	totalRecords := 0
	attemptID := r.newID("attempt")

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
		if !r.isExtensionConnected() {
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
		envelope, envErr := newEnvelope("collect.task", collectTask.TaskID, collectTask)
		if envErr != nil {
			r.unregisterWaiter(collectTask.TaskID)
			r.markStepFailed(ctx, step, envErr.Error(), "DISPATCH_FAILED", nil)
			return envErr
		}
		transport := r.transportSnapshot()
		if transport == nil {
			r.unregisterWaiter(collectTask.TaskID)
			r.markStepFailed(ctx, step, ErrExtensionDisconnected.Error(), "EXTENSION_DISCONNECTED", nil)
			return ErrExtensionDisconnected
		}
		if sendErr := transport.Send(envelope); sendErr != nil {
			r.unregisterWaiter(collectTask.TaskID)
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
			r.markStepFailed(ctx, step, message, code, outcome.failure)
			err := fmt.Errorf("collection: %s: %s", platform, message)
			if permanentExtensionFailure(code) {
				return taskengine.Permanent(err)
			}
			return err
		}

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
	_, _ = r.engine.AddTaskEvent(ctx, taskengine.AddTaskEventInput{
		TaskID:    taskID,
		Level:     level,
		Type:      eventType,
		Code:      code,
		Message:   message,
		Stage:     stage,
		PageIndex: pageIndex,
		URL:       pageURL,
		Data:      data,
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

	ingested, err := r.ingestResult(ctx, payload, pageIndex, chunkIndex)
	if err != nil {
		return err
	}
	if transport := r.transportSnapshot(); transport != nil {
		ack := collectResultAckPayload{
			TaskID:      payload.TaskID,
			PageIndex:   pageIndex,
			ChunkIndex:  chunkIndex,
			ProcessedAt: r.timestamp(),
		}
		if ackEnv, ackErr := newEnvelope("collect.result.ack", payload.TaskID, ack); ackErr == nil {
			_ = transport.Send(ackEnv)
		}
	}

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
	return nil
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

func stringValue(value any) string {
	if s, ok := value.(string); ok {
		return s
	}
	return ""
}

func numberOf(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case int:
		return float64(v), true
	case json.Number:
		f, err := v.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		return f, err == nil
	default:
		return 0, false
	}
}

func priceValue(record map[string]any) (*float64, string) {
	currency := strings.ToUpper(strings.TrimSpace(stringValue(record["currency"])))
	switch price := record["price"].(type) {
	case map[string]any:
		amount, ok := numberOf(price["amount"])
		if !ok {
			return nil, currency
		}
		if cur := strings.ToUpper(strings.TrimSpace(stringValue(price["currency"]))); cur != "" {
			currency = cur
		}
		return &amount, currency
	default:
		if amount, ok := numberOf(record["price"]); ok {
			return &amount, currency
		}
		return nil, currency
	}
}

func stringArrayJSON(value any) string {
	var items []string
	switch v := value.(type) {
	case []any:
		for _, item := range v {
			if s, ok := item.(string); ok && strings.TrimSpace(s) != "" {
				items = append(items, s)
			}
		}
	case []string:
		items = append(items, v...)
	}
	if items == nil {
		items = []string{}
	}
	raw, _ := json.Marshal(items)
	return string(raw)
}

func objectJSON(value any) string {
	if m, ok := value.(map[string]any); ok {
		raw, err := json.Marshal(m)
		if err == nil {
			return string(raw)
		}
	}
	return "{}"
}

func (r *Runner) ingestResult(
	ctx context.Context,
	payload collectResultPayload,
	pageIndex int,
	chunkIndex int,
) (int, error) {
	r.ingestMu.Lock()
	defer r.ingestMu.Unlock()

	rawPayload, err := json.Marshal(payload)
	if err != nil {
		return 0, fmt.Errorf("collection: encode chunk: %w", err)
	}
	sum := sha256.Sum256(rawPayload)
	hash := hex.EncodeToString(sum[:])

	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("collection: begin chunk tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var processedAt sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT processed_at FROM collection_result_chunks
		WHERE task_id = ? AND page_index = ? AND chunk_index = ?`,
		payload.TaskID, pageIndex, chunkIndex).Scan(&processedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, fmt.Errorf("collection: lookup chunk: %w", err)
	}
	if err == nil && processedAt.Valid && processedAt.String != "" {
		return 0, nil
	}

	now := r.timestamp()
	if errors.Is(err, sql.ErrNoRows) {
		if _, err := tx.ExecContext(ctx, `INSERT INTO collection_result_chunks
			(id, task_id, page_index, chunk_index, payload, hash, created_at, attempt_count)
			VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
			r.newID("chunk"), payload.TaskID, pageIndex, chunkIndex, string(rawPayload), hash, now); err != nil {
			return 0, fmt.Errorf("collection: save chunk: %w", err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `UPDATE collection_result_chunks
			SET payload = ?, hash = ? WHERE task_id = ? AND page_index = ? AND chunk_index = ?`,
			string(rawPayload), hash, payload.TaskID, pageIndex, chunkIndex); err != nil {
			return 0, fmt.Errorf("collection: update chunk: %w", err)
		}
	}

	researchTaskID := researchTaskIDOf(payload.TaskID)
	var marketID string
	var taskPayloadRaw sql.NullString
	if err := tx.QueryRowContext(ctx, "SELECT payload_json FROM task_jobs WHERE id = ?", researchTaskID).Scan(&taskPayloadRaw); err == nil && taskPayloadRaw.Valid {
		var decoded researchTaskPayload
		if json.Unmarshal([]byte(taskPayloadRaw.String), &decoded) == nil {
			marketID = strings.TrimSpace(decoded.Input.MarketID)
		}
	}

	var ingested int
	switch payload.Action {
	case "reviews":
		ingested, err = r.ingestReviewsTx(ctx, tx, payload, now)
	case "seller_detail":
		ingested, err = r.ingestSellersTx(ctx, tx, payload, now)
	default:
		ingested, err = r.ingestListingsTx(ctx, tx, payload, marketID, now)
	}
	if err != nil {
		_, _ = r.db.ExecContext(ctx, `UPDATE collection_result_chunks
			SET attempt_count = attempt_count + 1, last_error = ?
			WHERE task_id = ? AND page_index = ? AND chunk_index = ?`,
			err.Error(), payload.TaskID, pageIndex, chunkIndex)
		return 0, err
	}

	if _, err := tx.ExecContext(ctx, `UPDATE collection_result_chunks
		SET processed_at = ?, attempt_count = attempt_count + 1, last_error = NULL
		WHERE task_id = ? AND page_index = ? AND chunk_index = ?`,
		now, payload.TaskID, pageIndex, chunkIndex); err != nil {
		return 0, fmt.Errorf("collection: mark chunk processed: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("collection: commit chunk: %w", err)
	}
	return ingested, nil
}

func (r *Runner) ingestListingsTx(
	ctx context.Context,
	tx *sql.Tx,
	payload collectResultPayload,
	marketID string,
	now string,
) (int, error) {
	ingested := 0
	for _, record := range payload.Records {
		externalID := strings.TrimSpace(stringValue(record["externalId"]))
		title := strings.TrimSpace(stringValue(record["title"]))
		if externalID == "" || title == "" {
			continue
		}
		listingURL := strings.TrimSpace(stringValue(record["url"]))
		if listingURL == "" {
			listingURL = payload.PageURL
		}
		description := stringValue(record["description"])
		price, currency := priceValue(record)
		category := stringValue(record["category"])
		imagesJSON := stringArrayJSON(record["images"])
		if imagesJSON == "[]" {
			imagesJSON = stringArrayJSON(record["imageUrls"])
		}
		attributesJSON := objectJSON(record["attributes"])
		var priceArg any
		if price != nil {
			priceArg = *price
		}
		var currencyArg any
		if currency != "" {
			currencyArg = currency
		}
		var sellerIDArg any
		if seller, ok := record["seller"].(map[string]any); ok {
			sellerID, err := r.upsertSellerTx(ctx, tx, payload.Platform, seller, now)
			if err != nil {
				return ingested, err
			}
			if sellerID != "" {
				sellerIDArg = sellerID
			}
		}
		var marketIDArg any
		if marketID != "" {
			marketIDArg = marketID
		}

		var listingID string
		err := tx.QueryRowContext(ctx, `SELECT id FROM platform_listings
			WHERE platform_id = ? AND external_id = ?`, payload.Platform, externalID).Scan(&listingID)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			listingID = r.newID("listing")
			if _, err := tx.ExecContext(ctx, `INSERT INTO platform_listings
				(id, platform_id, external_id, url, title, description, price, currency, seller_id,
				 category, image_urls_json, attributes_json, first_seen_at, last_seen_at, market_id)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				listingID, payload.Platform, externalID, listingURL, title, nullableString(description),
				priceArg, currencyArg, sellerIDArg, nullableString(category),
				imagesJSON, attributesJSON, payload.ExtractedAt, payload.ExtractedAt, marketIDArg); err != nil {
				return ingested, fmt.Errorf("collection: insert listing %s: %w", externalID, err)
			}
		case err != nil:
			return ingested, fmt.Errorf("collection: lookup listing %s: %w", externalID, err)
		default:
			if _, err := tx.ExecContext(ctx, `UPDATE platform_listings SET
				url = ?, title = ?, description = ?, price = ?, currency = ?,
				seller_id = COALESCE(?, seller_id), category = ?, image_urls_json = ?,
				attributes_json = ?, last_seen_at = ?,
				market_id = COALESCE(?, market_id)
				WHERE id = ?`,
				listingURL, title, nullableString(description), priceArg, currencyArg, sellerIDArg,
				nullableString(category), imagesJSON, attributesJSON, payload.ExtractedAt,
				marketIDArg, listingID); err != nil {
				return ingested, fmt.Errorf("collection: update listing %s: %w", externalID, err)
			}
		}

		observedAt := strings.TrimSpace(payload.ExtractedAt)
		if observedAt == "" {
			observedAt = now
		}
		var rankArg, ratingArg, reviewCountArg any
		if pos, ok := numberOf(record["searchPosition"]); ok && pos > 0 {
			rankArg = int(pos)
		}
		if rating, ok := numberOf(record["rating"]); ok {
			ratingArg = rating
		}
		if count, ok := numberOf(record["reviewCount"]); ok {
			reviewCountArg = int(count)
		}
		distributionArg := ratingDistributionJSON(record)
		if _, err := tx.ExecContext(ctx, `INSERT INTO listing_observations
			(id, listing_id, observed_at, price, currency, review_count, rating, rank, source_id,
			 created_at, rating_distribution_json)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			r.newID("obs"), listingID, observedAt, priceArg, currencyArg, reviewCountArg,
			ratingArg, rankArg, payload.Platform, now, distributionArg); err != nil {
			return ingested, fmt.Errorf("collection: insert observation: %w", err)
		}
		ingested++
	}
	return ingested, nil
}

func nullableString(value string) any {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return value
}

// ratingDistributionJSON validates an optional platform-declared 1-5 star
// histogram and returns a canonical JSON string, or nil when absent/invalid.
func ratingDistributionJSON(record map[string]any) any {
	raw, ok := record["ratingDistribution"].([]any)
	if !ok || len(raw) == 0 {
		return nil
	}
	byRating := map[int]map[string]any{}
	for _, item := range raw {
		bucket, ok := item.(map[string]any)
		if !ok {
			continue
		}
		ratingValue, ok := numberOf(bucket["rating"])
		if !ok {
			continue
		}
		rating := int(ratingValue)
		if float64(rating) != ratingValue || rating < 1 || rating > 5 {
			continue
		}
		if _, duplicate := byRating[rating]; duplicate {
			continue
		}
		entry := map[string]any{"rating": rating}
		if ratio, ok := numberOf(bucket["ratio"]); ok && ratio >= 0 && ratio <= 1 {
			entry["ratio"] = ratio
		}
		if count, ok := numberOf(bucket["count"]); ok && count >= 0 && count == float64(int(count)) {
			entry["count"] = int(count)
		}
		if _, hasRatio := entry["ratio"]; !hasRatio {
			if _, hasCount := entry["count"]; !hasCount {
				continue
			}
		}
		byRating[rating] = entry
	}
	if len(byRating) == 0 {
		return nil
	}
	ordered := make([]map[string]any, 0, len(byRating))
	for rating := 5; rating >= 1; rating-- {
		if bucket, ok := byRating[rating]; ok {
			ordered = append(ordered, bucket)
		}
	}
	encoded, err := json.Marshal(ordered)
	if err != nil {
		return nil
	}
	return string(encoded)
}

func (r *Runner) upsertSellerTx(
	ctx context.Context,
	tx *sql.Tx,
	platform string,
	seller map[string]any,
	now string,
) (string, error) {
	externalID := strings.TrimSpace(stringValue(seller["externalId"]))
	if externalID == "" {
		return "", nil
	}
	name := strings.TrimSpace(stringValue(seller["name"]))
	var sellerID string
	err := tx.QueryRowContext(ctx, "SELECT id FROM sellers WHERE platform = ? AND external_id = ?",
		platform, externalID).Scan(&sellerID)
	if errors.Is(err, sql.ErrNoRows) {
		sellerID = r.newID("seller")
		if _, err := tx.ExecContext(ctx, `INSERT INTO sellers
			(id, platform, external_id, name, metadata_json, created_at, updated_at)
			VALUES (?, ?, ?, ?, '{}', ?, ?)`,
			sellerID, platform, externalID, nullableString(name), now, now); err != nil {
			return "", fmt.Errorf("collection: insert seller %s: %w", externalID, err)
		}
		return sellerID, nil
	}
	if err != nil {
		return "", fmt.Errorf("collection: lookup seller %s: %w", externalID, err)
	}
	if name != "" {
		if _, err := tx.ExecContext(ctx, "UPDATE sellers SET name = ?, updated_at = ? WHERE id = ?",
			name, now, sellerID); err != nil {
			return "", fmt.Errorf("collection: update seller %s: %w", externalID, err)
		}
	}
	return sellerID, nil
}

func (r *Runner) ingestSellersTx(
	ctx context.Context,
	tx *sql.Tx,
	payload collectResultPayload,
	now string,
) (int, error) {
	ingested := 0
	for _, record := range payload.Records {
		sellerID, err := r.upsertSellerTx(ctx, tx, payload.Platform, record, now)
		if err != nil {
			return ingested, err
		}
		if sellerID != "" {
			ingested++
		}
	}
	return ingested, nil
}

func (r *Runner) ingestReviewsTx(
	ctx context.Context,
	tx *sql.Tx,
	payload collectResultPayload,
	now string,
) (int, error) {
	ingested := 0
	for _, record := range payload.Records {
		listingExternalID := strings.TrimSpace(stringValue(record["listingId"]))
		externalID := strings.TrimSpace(stringValue(record["externalId"]))
		content := stringValue(record["content"])
		createdAt := strings.TrimSpace(stringValue(record["createdAt"]))
		rating, hasRating := numberOf(record["rating"])
		if listingExternalID == "" || externalID == "" || !hasRating || content == "" || createdAt == "" {
			return ingested, fmt.Errorf("collection: review record is missing required fields")
		}
		var listingID string
		if err := tx.QueryRowContext(ctx, `SELECT id FROM platform_listings
			WHERE platform_id = ? AND external_id = ?`,
			payload.Platform, listingExternalID).Scan(&listingID); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ingested, fmt.Errorf("collection: review references unknown listing %s", listingExternalID)
			}
			return ingested, fmt.Errorf("collection: lookup review listing: %w", err)
		}
		var existingID string
		err := tx.QueryRowContext(ctx, "SELECT id FROM reviews WHERE listing_id = ? AND external_id = ?",
			listingID, externalID).Scan(&existingID)
		if errors.Is(err, sql.ErrNoRows) {
			if _, err := tx.ExecContext(ctx, `INSERT INTO reviews
				(id, listing_id, external_id, rating, content, language, country, created_at, collected_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				r.newID("review"), listingID, externalID, rating, content,
				nullableString(stringValue(record["language"])),
				nullableString(stringValue(record["country"])),
				createdAt, now); err != nil {
				return ingested, fmt.Errorf("collection: insert review: %w", err)
			}
		} else if err != nil {
			return ingested, fmt.Errorf("collection: lookup review: %w", err)
		} else {
			if _, err := tx.ExecContext(ctx, `UPDATE reviews
				SET rating = ?, content = ?, language = ?, country = ?, created_at = ?, collected_at = ?
				WHERE id = ?`,
				rating, content,
				nullableString(stringValue(record["language"])),
				nullableString(stringValue(record["country"])),
				createdAt, now, existingID); err != nil {
				return ingested, fmt.Errorf("collection: update review: %w", err)
			}
		}
		ingested++
	}
	return ingested, nil
}
