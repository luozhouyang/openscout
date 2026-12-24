package services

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
	"time"

	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

const (
	researchCollectionStepPrefix = "collect_marketplace:"
	researchNormalizeStep        = "normalize"
	researchPersistStep          = "persist"
	researchISO                  = "2006-01-02T15:04:05.000Z"
)

var researchSupportedPlatforms = []string{"etsy", "temu", "amazon"}

var researchSupportedPlatformSet = map[string]struct{}{
	"etsy":   {},
	"temu":   {},
	"amazon": {},
}

// TaskEnqueuer is the minimal taskengine capability needed to queue a
// collection job. *taskengine.Engine satisfies it.
type TaskEnqueuer interface {
	Insert(ctx context.Context, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
}

// taskQueueEnqueuer is the optional task-aware enqueue surface implemented by
// *taskengine.Engine so jobs are attached to a task attempt transactionally.
type taskQueueEnqueuer interface {
	QueueTask(ctx context.Context, taskID string, args river.JobArgs, opts *river.InsertOpts) (*rivertype.JobInsertResult, error)
}

// ResearchTimeRange mirrors ResearchTimeRangeSchema.
type ResearchTimeRange struct {
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
}

// ResearchTaskInput mirrors ResearchTaskInputSchema.
type ResearchTaskInput struct {
	Goal                  string             `json:"goal"`
	Platforms             []string           `json:"platforms"`
	TargetProfitMargin    *float64           `json:"targetProfitMargin,omitempty"`
	CompetitionPreference string             `json:"competitionPreference,omitempty"`
	TimeRange             *ResearchTimeRange `json:"timeRange,omitempty"`
	Mode                  string             `json:"mode,omitempty"`
	URL                   string             `json:"url,omitempty"`
	MarketID              string             `json:"marketId,omitempty"`
}

// ResearchListInput mirrors ResearchListInputSchema.
type ResearchListInput struct {
	Status         string `json:"status,omitempty"`
	CollectionOnly bool   `json:"collectionOnly,omitempty"`
	Limit          int    `json:"limit,omitempty"`
	Offset         int    `json:"offset,omitempty"`
}

// ResearchIDInput carries a single research task id.
type ResearchIDInput struct {
	ID string `json:"id"`
}

// ResearchRetryInput mirrors ResearchRetryInputSchema.
type ResearchRetryInput struct {
	ID   string `json:"id"`
	Mode string `json:"mode,omitempty"`
}

// ResearchUpdateInput mirrors ResearchUpdateInputSchema.
type ResearchUpdateInput struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ResearchRerunStepInput mirrors ResearchRerunStepInputSchema.
type ResearchRerunStepInput struct {
	TaskID string `json:"taskId"`
	StepID string `json:"stepId"`
}

// ResearchCollectReviewsInput mirrors ResearchCollectReviewsInputSchema.
type ResearchCollectReviewsInput struct {
	ProductID string `json:"productId"`
	ListingID string `json:"listingId"`
}

// ResearchCollectListingReviewsInput starts review collection for any persisted listing.
type ResearchCollectListingReviewsInput struct {
	ListingID string `json:"listingId"`
}

// ResearchDeleteOutput mirrors ResearchDeleteOutputSchema.
type ResearchDeleteOutput struct {
	Deleted bool `json:"deleted"`
}

// ResearchDeleteTasksInput carries the task ids to delete permanently.
type ResearchDeleteTasksInput struct {
	IDs []string `json:"ids"`
}

// ResearchDeleteTasksOutput reports how many tasks were permanently deleted.
type ResearchDeleteTasksOutput struct {
	Deleted int `json:"deleted"`
}

// ResearchTask mirrors ResearchTaskSchema.
type ResearchTask struct {
	ID                  string            `json:"id"`
	Name                string            `json:"name"`
	Status              string            `json:"status"`
	Input               ResearchTaskInput `json:"input"`
	Platforms           []string          `json:"platforms"`
	Progress            float64           `json:"progress"`
	StartedAt           string            `json:"startedAt,omitempty"`
	CompletedAt         string            `json:"completedAt,omitempty"`
	CreatedAt           string            `json:"createdAt"`
	LastFailure         json.RawMessage   `json:"lastFailure,omitempty"`
	LastStage           string            `json:"lastStage,omitempty"`
	LastProgressMessage string            `json:"lastProgressMessage,omitempty"`
	LastActivityAt      string            `json:"lastActivityAt,omitempty"`
	NextAttemptAt       string            `json:"nextAttemptAt,omitempty"`
	AttemptCount        int               `json:"attemptCount"`
}

// ResearchTaskStep mirrors ResearchTaskStepSchema.
type ResearchTaskStep struct {
	ID          string          `json:"id"`
	TaskID      string          `json:"taskId"`
	Name        string          `json:"name"`
	Status      string          `json:"status"`
	Input       json.RawMessage `json:"input,omitempty"`
	Output      json.RawMessage `json:"output,omitempty"`
	StartedAt   string          `json:"startedAt,omitempty"`
	CompletedAt string          `json:"completedAt,omitempty"`
	Error       string          `json:"error,omitempty"`
	ErrorCode   string          `json:"errorCode,omitempty"`
	Failure     json.RawMessage `json:"failure,omitempty"`
	RetryCount  int             `json:"retryCount"`
}

// CollectionTaskEvent mirrors CollectionTaskEventSchema.
type CollectionTaskEvent struct {
	ID        string          `json:"id"`
	TaskID    string          `json:"taskId"`
	AttemptID string          `json:"attemptId,omitempty"`
	At        string          `json:"at"`
	Level     string          `json:"level"`
	Type      string          `json:"type"`
	Code      string          `json:"code,omitempty"`
	Message   string          `json:"message,omitempty"`
	Stage     string          `json:"stage,omitempty"`
	PageIndex *int            `json:"pageIndex,omitempty"`
	URL       string          `json:"url,omitempty"`
	Data      json.RawMessage `json:"data"`
}

// ResearchTaskDetail mirrors ResearchTaskDetailSchema.
type ResearchTaskDetail struct {
	ResearchTask
	Steps  []ResearchTaskStep    `json:"steps"`
	Events []CollectionTaskEvent `json:"events"`
}

// ResearchServiceOptions configures ResearchService.
type ResearchServiceOptions struct {
	DB       *sql.DB
	Engine   *taskengine.Engine
	Enqueuer TaskEnqueuer
	Now      func() time.Time
	NewID    func(prefix string) string
}

// ResearchService exposes research/collection task bindings to the frontend.
type ResearchService struct {
	db       *sql.DB
	research *repositories.Research
	engine   *taskengine.Engine
	enqueuer TaskEnqueuer
	now      func() time.Time
	newID    func(prefix string) string
}

// NewResearchService creates a ResearchService backed by db and an optional
// task engine used to enqueue collection jobs.
func NewResearchService(db *sql.DB, engines ...*taskengine.Engine) *ResearchService {
	opts := ResearchServiceOptions{DB: db}
	if len(engines) > 0 {
		opts.Engine = engines[0]
	}
	return NewResearchServiceWithOptions(opts)
}

// NewResearchServiceWithOptions creates a ResearchService with injected
// dependencies.
func NewResearchServiceWithOptions(opts ResearchServiceOptions) *ResearchService {
	db := opts.DB
	engine := opts.Engine
	if engine != nil && db == nil {
		db = engine.DB()
	}
	enqueuer := opts.Enqueuer
	if enqueuer == nil && engine != nil {
		enqueuer = engine
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	newID := opts.NewID
	if newID == nil {
		newID = researchNewID
	}
	var repo *repositories.Research
	if db != nil {
		repo = repositories.NewResearch(db)
	}
	return &ResearchService{
		db:       db,
		research: repo,
		engine:   engine,
		enqueuer: enqueuer,
		now:      now,
		newID:    newID,
	}
}

func researchNewID(prefix string) string {
	var b [12]byte
	if _, err := rand.Read(b[:]); err != nil {
		return fmt.Sprintf("%s-%d", prefix, time.Now().UnixNano())
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}

func (s *ResearchService) timestamp() string {
	now := time.Now
	if s != nil && s.now != nil {
		now = s.now
	}
	return now().UTC().Format(researchISO)
}

func researchStringPtr(v string) *string { return &v }

func researchRawJSON(v *string) json.RawMessage {
	if v == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*v)
	if trimmed == "" || !json.Valid([]byte(trimmed)) {
		return nil
	}
	return json.RawMessage(trimmed)
}

func researchStringValue(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

func researchNormalizeStatus(status string) string {
	switch strings.TrimSpace(status) {
	case "queued", "pending":
		return "pending"
	case "scheduled", "retrying", "retry_scheduled":
		return "retry_scheduled"
	case "running":
		return "running"
	case "waiting_for_browser":
		return "waiting_for_browser"
	case "paused":
		return "paused"
	case "cancel_requested":
		return "cancel_requested"
	case "blocked":
		return "blocked"
	case "completed":
		return "completed"
	case "partial":
		return "partial"
	case "failed":
		return "failed"
	case "cancelled":
		return "cancelled"
	default:
		return strings.TrimSpace(status)
	}
}

func researchIsTerminalStatus(status string) bool {
	switch researchNormalizeStatus(status) {
	case "completed", "partial", "failed", "cancelled":
		return true
	default:
		return false
	}
}

func researchStoredStatuses(status string) []string {
	switch researchNormalizeStatus(status) {
	case "pending":
		return []string{"pending", "queued"}
	case "retry_scheduled":
		return []string{"retry_scheduled", "retrying", "scheduled"}
	default:
		return []string{researchNormalizeStatus(status)}
	}
}

func researchValidStatus(status string) bool {
	switch strings.TrimSpace(status) {
	case "pending", "running", "waiting_for_browser", "paused", "cancel_requested",
		"retry_scheduled", "blocked", "completed", "partial", "failed", "cancelled":
		return true
	default:
		return false
	}
}

type researchTaskPayload struct {
	Input     ResearchTaskInput `json:"input"`
	Platforms []string          `json:"platforms"`
	RunID     *string           `json:"runId,omitempty"`
}

func decodeResearchPayload(payloadJSON string) (ResearchTaskInput, []string) {
	var payload struct {
		Input     json.RawMessage `json:"input"`
		Platforms []string        `json:"platforms"`
		RunID     *string         `json:"runId,omitempty"`
	}
	var input ResearchTaskInput
	if strings.TrimSpace(payloadJSON) != "" {
		if err := json.Unmarshal([]byte(payloadJSON), &payload); err == nil {
			if len(payload.Input) > 0 && string(payload.Input) != "null" {
				_ = json.Unmarshal(payload.Input, &input)
			} else {
				_ = json.Unmarshal([]byte(payloadJSON), &input)
			}
		}
	}
	platforms := payload.Platforms
	if len(platforms) == 0 {
		platforms = input.Platforms
	}
	if platforms == nil {
		platforms = []string{}
	}
	if input.Platforms == nil {
		input.Platforms = platforms
	}
	return input, platforms
}

func (s *ResearchService) toResearchTask(rec *repositories.ResearchTaskRecord) ResearchTask {
	input, platforms := decodeResearchPayload(rec.PayloadJSON)
	task := ResearchTask{
		ID:                  rec.ID,
		Name:                rec.Name,
		Status:              researchNormalizeStatus(rec.Status),
		Input:               input,
		Platforms:           platforms,
		Progress:            rec.Progress,
		StartedAt:           researchStringValue(rec.StartedAt),
		CompletedAt:         researchStringValue(rec.CompletedAt),
		CreatedAt:           rec.CreatedAt,
		LastFailure:         researchRawJSON(rec.LastFailureJSON),
		LastStage:           researchStringValue(rec.LastStage),
		LastProgressMessage: researchStringValue(rec.LastProgressMessage),
		LastActivityAt:      researchStringValue(rec.LastActivityAt),
		NextAttemptAt:       researchStringValue(rec.NextAttemptAt),
		AttemptCount:        rec.AttemptCount,
	}
	return task
}

func (s *ResearchService) toResearchTaskStep(rec *repositories.ResearchTaskStepRecord) ResearchTaskStep {
	return ResearchTaskStep{
		ID:          rec.ID,
		TaskID:      rec.TaskID,
		Name:        rec.Name,
		Status:      researchNormalizeStatus(rec.Status),
		Input:       researchRawJSON(rec.InputJSON),
		Output:      researchRawJSON(rec.OutputJSON),
		StartedAt:   researchStringValue(rec.StartedAt),
		CompletedAt: researchStringValue(rec.CompletedAt),
		Error:       researchStringValue(rec.Error),
		ErrorCode:   researchStringValue(rec.ErrorCode),
		Failure:     researchRawJSON(rec.FailureJSON),
		RetryCount:  rec.RetryCount,
	}
}

func (s *ResearchService) toCollectionTaskEvent(rec *repositories.ResearchTaskEventRecord) CollectionTaskEvent {
	data := researchRawJSON(&rec.DataJSON)
	if len(data) == 0 {
		data = json.RawMessage("{}")
	}
	return CollectionTaskEvent{
		ID:        rec.ID,
		TaskID:    rec.TaskID,
		AttemptID: researchStringValue(rec.AttemptID),
		At:        rec.At,
		Level:     rec.Level,
		Type:      rec.Type,
		Code:      researchStringValue(rec.Code),
		Message:   researchStringValue(rec.Message),
		Stage:     researchStringValue(rec.Stage),
		PageIndex: rec.PageIndex,
		URL:       researchStringValue(rec.URL),
		Data:      data,
	}
}

func (s *ResearchService) requireRepo() error {
	if s == nil || s.research == nil || s.db == nil {
		return apperr.New(apperr.CodeInternal, "research service is not configured")
	}
	return nil
}

func (s *ResearchService) requireTask(ctx context.Context, id string) (*repositories.ResearchTaskRecord, error) {
	rec, err := s.research.GetResearchTask(ctx, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, apperr.New(apperr.CodeNotFound, "research task not found", apperr.WithContext(map[string]any{
				"reason": "not_found",
				"taskId": id,
				"id":     id,
			}))
		}
		return nil, internalError(err)
	}
	return rec, nil
}

func (s *ResearchService) saveTask(ctx context.Context, rec *repositories.ResearchTaskRecord) error {
	if err := s.research.UpdateTask(ctx, *rec); err != nil {
		return internalError(err)
	}
	if s.engine != nil {
		_ = s.engine.EmitResearchTaskUpdated(ctx, rec.ID)
	}
	return nil
}

func (s *ResearchService) appendEvent(ctx context.Context, taskID, level, eventType, message, stage string, data any) error {
	dataJSON := "{}"
	if data != nil {
		raw, err := json.Marshal(data)
		if err != nil {
			return internalError(err)
		}
		dataJSON = string(raw)
	}
	event := repositories.ResearchTaskEventRecord{
		ID:       s.newID("evt"),
		TaskID:   taskID,
		At:       s.timestamp(),
		Level:    level,
		Type:     eventType,
		DataJSON: dataJSON,
	}
	if message != "" {
		event.Message = researchStringPtr(message)
	}
	if stage != "" {
		event.Stage = researchStringPtr(stage)
	}
	if _, err := s.research.AddEvent(ctx, event); err != nil {
		return internalError(err)
	}
	return nil
}

func (s *ResearchService) enqueueCollection(ctx context.Context, taskID string) (*int64, error) {
	if s.enqueuer == nil {
		return nil, nil
	}
	args := taskengine.CollectionJobArgs{TaskID: taskID}
	var (
		result *rivertype.JobInsertResult
		err    error
	)
	if queue, ok := s.enqueuer.(taskQueueEnqueuer); ok {
		result, err = queue.QueueTask(ctx, taskID, args, nil)
	} else {
		result, err = s.enqueuer.Insert(ctx, args, nil)
	}
	if err != nil {
		return nil, internalError(err)
	}
	if result == nil || result.Job == nil {
		return nil, apperr.New(apperr.CodeInternal, "task engine returned an empty job result")
	}
	id := result.Job.ID
	return &id, nil
}

func validateResearchTaskInput(input ResearchTaskInput) (ResearchTaskInput, []string, error) {
	goal := strings.TrimSpace(input.Goal)
	if goal == "" {
		return ResearchTaskInput{}, nil, invalidInput("goal is required")
	}
	platforms := make([]string, 0, len(input.Platforms))
	seen := make(map[string]struct{}, len(input.Platforms))
	for _, platform := range input.Platforms {
		normalized := strings.ToLower(strings.TrimSpace(platform))
		if normalized == "" {
			continue
		}
		if _, ok := seen[normalized]; ok {
			continue
		}
		seen[normalized] = struct{}{}
		platforms = append(platforms, normalized)
	}
	if len(platforms) == 0 {
		return ResearchTaskInput{}, nil, invalidInput("a research task needs at least one platform")
	}
	for _, platform := range platforms {
		if _, ok := researchSupportedPlatformSet[platform]; !ok {
			return ResearchTaskInput{}, nil, apperr.New(
				"CONNECTOR_UNSUPPORTED",
				fmt.Sprintf("Unsupported collection platform: %s", platform),
				apperr.WithContext(map[string]any{
					"platform":  platform,
					"supported": append([]string(nil), researchSupportedPlatforms...),
				}),
			)
		}
	}
	mode := strings.TrimSpace(input.Mode)
	switch mode {
	case "", "search", "link", "reviews":
	default:
		return ResearchTaskInput{}, nil, invalidInput(fmt.Sprintf("unsupported collection mode: %s", input.Mode))
	}
	if mode == "link" || mode == "reviews" {
		if strings.TrimSpace(input.URL) == "" {
			return ResearchTaskInput{}, nil, invalidInput(fmt.Sprintf("mode %q requires a url", mode))
		}
		if len(platforms) != 1 {
			return ResearchTaskInput{}, nil, invalidInput(fmt.Sprintf("mode %q requires exactly one platform", mode))
		}
	}
	if strings.TrimSpace(input.URL) != "" {
		parsed, err := url.Parse(strings.TrimSpace(input.URL))
		if err != nil || parsed.Scheme == "" || parsed.Host == "" ||
			(parsed.Scheme != "http" && parsed.Scheme != "https") {
			return ResearchTaskInput{}, nil, invalidInput("url must be a valid http(s) URL")
		}
	}
	if input.TargetProfitMargin != nil && (*input.TargetProfitMargin < 0 || *input.TargetProfitMargin > 1) {
		return ResearchTaskInput{}, nil, invalidInput("targetProfitMargin must be between 0 and 1")
	}
	preference := strings.TrimSpace(input.CompetitionPreference)
	switch preference {
	case "", "low", "medium", "high", "any":
	default:
		return ResearchTaskInput{}, nil, invalidInput(fmt.Sprintf("unsupported competitionPreference: %s", input.CompetitionPreference))
	}
	normalized := input
	normalized.Goal = goal
	normalized.Platforms = platforms
	normalized.Mode = mode
	normalized.URL = strings.TrimSpace(input.URL)
	normalized.CompetitionPreference = preference
	normalized.MarketID = strings.TrimSpace(input.MarketID)
	return normalized, platforms, nil
}

// Create creates a collection/research task with its planned steps and a
// persisted "created" event.
func (s *ResearchService) Create(input ResearchTaskInput) (ResearchTask, error) {
	return s.CreateTask(input)
}

// CreateTask creates a collection/research task.
func (s *ResearchService) CreateTask(input ResearchTaskInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	normalized, platforms, err := validateResearchTaskInput(input)
	if err != nil {
		return ResearchTask{}, err
	}
	now := s.timestamp()
	taskID := s.newID("task")
	payload := researchTaskPayload{Input: normalized, Platforms: platforms}
	payloadJSON, err := json.Marshal(payload)
	if err != nil {
		return ResearchTask{}, internalError(err)
	}
	task := repositories.ResearchTaskRecord{
		ID:          taskID,
		Kind:        repositories.ResearchCollectionKind,
		Name:        normalized.Goal,
		Status:      "pending",
		PayloadJSON: string(payloadJSON),
		Progress:    0,
		CreatedAt:   now,
	}
	steps := make([]repositories.ResearchTaskStepRecord, 0, len(platforms)+2)
	for _, platform := range platforms {
		stepInput := map[string]any{
			"platform": platform,
			"goal":     normalized.Goal,
		}
		if normalized.Mode != "" {
			stepInput["mode"] = normalized.Mode
		}
		if normalized.URL != "" {
			stepInput["url"] = normalized.URL
		}
		if normalized.MarketID != "" {
			stepInput["marketId"] = normalized.MarketID
		}
		inputJSON, err := json.Marshal(stepInput)
		if err != nil {
			return ResearchTask{}, internalError(err)
		}
		inputStr := string(inputJSON)
		steps = append(steps, repositories.ResearchTaskStepRecord{
			ID:        s.newID("step"),
			TaskID:    taskID,
			Name:      researchCollectionStepPrefix + platform,
			Status:    "pending",
			InputJSON: &inputStr,
			CreatedAt: now,
		})
	}
	for _, name := range []string{researchNormalizeStep, researchPersistStep} {
		steps = append(steps, repositories.ResearchTaskStepRecord{
			ID:        s.newID("step"),
			TaskID:    taskID,
			Name:      name,
			Status:    "pending",
			CreatedAt: now,
		})
	}
	eventData, err := json.Marshal(map[string]any{"platforms": platforms})
	if err != nil {
		return ResearchTask{}, internalError(err)
	}
	message := "Task created"
	stage := "created"
	event := repositories.ResearchTaskEventRecord{
		ID:       s.newID("evt"),
		TaskID:   taskID,
		At:       now,
		Level:    "info",
		Type:     "created",
		Message:  &message,
		Stage:    &stage,
		DataJSON: string(eventData),
	}
	if err := s.research.CreateTaskWithSteps(context.Background(), task, steps, &event); err != nil {
		return ResearchTask{}, internalError(err)
	}
	return s.toResearchTask(&task), nil
}

// List lists research tasks with optional filtering and pagination.
func (s *ResearchService) List(inputs ...ResearchListInput) ([]ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return nil, err
	}
	var input ResearchListInput
	if len(inputs) > 0 {
		input = inputs[0]
	}
	if input.Offset < 0 {
		return nil, invalidInput("offset must be non-negative")
	}
	limit := input.Limit
	if limit <= 0 {
		limit = 50
	}
	filter := repositories.ResearchTaskFilter{
		CollectionOnly: input.CollectionOnly,
		Limit:          limit,
		Offset:         input.Offset,
	}
	if strings.TrimSpace(input.Status) != "" {
		if !researchValidStatus(input.Status) {
			return nil, invalidInput(fmt.Sprintf("invalid task status: %s", input.Status))
		}
		filter.Statuses = researchStoredStatuses(input.Status)
	}
	records, err := s.research.ListTasks(context.Background(), filter)
	if err != nil {
		return nil, internalError(err)
	}
	tasks := make([]ResearchTask, 0, len(records))
	for i := range records {
		tasks = append(tasks, s.toResearchTask(&records[i]))
	}
	return tasks, nil
}

// ListTasks is an alias for List.
func (s *ResearchService) ListTasks(inputs ...ResearchListInput) ([]ResearchTask, error) {
	return s.List(inputs...)
}

// Get returns a task with its steps and persisted timeline events.
func (s *ResearchService) Get(input ResearchIDInput) (ResearchTaskDetail, error) {
	return s.GetTask(input)
}

// GetTask returns a task detail by id.
func (s *ResearchService) GetTask(input ResearchIDInput) (ResearchTaskDetail, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTaskDetail{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTaskDetail{}, invalidInput("research task id is required")
	}
	ctx := context.Background()
	rec, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTaskDetail{}, err
	}
	stepRecords, err := s.research.ListSteps(ctx, id)
	if err != nil {
		return ResearchTaskDetail{}, internalError(err)
	}
	eventRecords, err := s.research.ListEvents(ctx, id)
	if err != nil {
		return ResearchTaskDetail{}, internalError(err)
	}
	detail := ResearchTaskDetail{
		ResearchTask: s.toResearchTask(rec),
		Steps:        make([]ResearchTaskStep, 0, len(stepRecords)),
		Events:       make([]CollectionTaskEvent, 0, len(eventRecords)),
	}
	for i := range stepRecords {
		detail.Steps = append(detail.Steps, s.toResearchTaskStep(&stepRecords[i]))
	}
	for i := range eventRecords {
		detail.Events = append(detail.Events, s.toCollectionTaskEvent(&eventRecords[i]))
	}
	return detail, nil
}

func (s *ResearchService) resetRetryableSteps(ctx context.Context, taskID, now string) error {
	steps, err := s.research.ListSteps(ctx, taskID)
	if err != nil {
		return internalError(err)
	}
	for i := range steps {
		step := steps[i]
		if !strings.HasPrefix(step.Name, researchCollectionStepPrefix) {
			continue
		}
		status := researchNormalizeStatus(step.Status)
		if status != "blocked" && status != "retry_scheduled" {
			continue
		}
		step.Status = "pending"
		step.StartedAt = nil
		step.CompletedAt = nil
		step.Error = nil
		step.ErrorCode = nil
		step.FailureJSON = nil
		step.OutputJSON = nil
		if err := s.research.UpdateStep(ctx, step); err != nil {
			return internalError(err)
		}
	}
	return nil
}

// Start starts a pending/paused/blocked/research task. When no task engine is
// configured the task is parked in the explicit waiting_for_browser state so
// callers never observe fabricated progress.
func (s *ResearchService) Start(input ResearchIDInput) (ResearchTask, error) {
	return s.StartTask(input)
}

// StartTask starts a research task.
func (s *ResearchService) StartTask(input ResearchIDInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTask{}, invalidInput("research task id is required")
	}
	ctx := context.Background()
	task, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTask{}, err
	}
	status := researchNormalizeStatus(task.Status)
	if researchIsTerminalStatus(status) {
		return ResearchTask{}, invalidInput(fmt.Sprintf("cannot start a %s research task", status))
	}
	if status == "running" {
		return s.toResearchTask(task), nil
	}
	now := s.timestamp()
	resetSteps := status == "blocked" || status == "retry_scheduled" || status == "paused"
	if resetSteps {
		if err := s.resetRetryableSteps(ctx, id, now); err != nil {
			return ResearchTask{}, err
		}
	}
	startedAt := task.StartedAt
	if startedAt == nil {
		startedAt = researchStringPtr(now)
	}
	task.StartedAt = startedAt
	task.LastActivityAt = researchStringPtr(now)
	if resetSteps {
		task.NextAttemptAt = nil
		task.LastFailureJSON = nil
		task.LastStage = nil
	}
	if s.enqueuer == nil {
		task.Status = "waiting_for_browser"
		if err := s.saveTask(ctx, task); err != nil {
			return ResearchTask{}, err
		}
		if err := s.appendEvent(ctx, id, "warning", "progress",
			"Waiting for browser extension connection", "waiting_for_browser",
			map[string]any{"code": "EXTENSION_DISCONNECTED"}); err != nil {
			return ResearchTask{}, err
		}
		return s.toResearchTask(task), nil
	}
	if task.RiverJobID == nil {
		jobID, err := s.enqueueCollection(ctx, id)
		if err != nil {
			return ResearchTask{}, err
		}
		task.RiverJobID = jobID
	}
	task.Status = "running"
	if err := s.saveTask(ctx, task); err != nil {
		return ResearchTask{}, err
	}
	return s.toResearchTask(task), nil
}

// Pause pauses a running or waiting research task.
func (s *ResearchService) Pause(input ResearchIDInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTask{}, invalidInput("research task id is required")
	}
	ctx := context.Background()
	task, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTask{}, err
	}
	status := researchNormalizeStatus(task.Status)
	if status == "paused" {
		return s.toResearchTask(task), nil
	}
	if status != "running" && status != "waiting_for_browser" &&
		status != "retry_scheduled" && status != "blocked" {
		return ResearchTask{}, invalidInput(fmt.Sprintf(
			"cannot pause a task in status %s; cancel a queued task instead", status))
	}
	now := s.timestamp()
	task.Status = "paused"
	task.LastActivityAt = researchStringPtr(now)
	if err := s.saveTask(ctx, task); err != nil {
		return ResearchTask{}, err
	}
	message := "Collection paused"
	task.LastProgressMessage = &message
	task.LastStage = researchStringPtr("pause")
	if err := s.saveTask(ctx, task); err != nil {
		return ResearchTask{}, err
	}
	if _, err := s.dispatchTaskCommand(ctx, id, taskengine.CommandTypePause,
		map[string]any{"reason": "user_pause"}); err != nil {
		return ResearchTask{}, internalError(err)
	}
	if err := s.appendEvent(ctx, id, "info", "progress", message, "pause", nil); err != nil {
		return ResearchTask{}, err
	}
	return s.toResearchTask(task), nil
}

// Resume resumes a paused research task.
func (s *ResearchService) Resume(input ResearchIDInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTask{}, invalidInput("research task id is required")
	}
	ctx := context.Background()
	task, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTask{}, err
	}
	status := researchNormalizeStatus(task.Status)
	if status == "running" {
		return s.toResearchTask(task), nil
	}
	if status != "paused" {
		return ResearchTask{}, invalidInput(fmt.Sprintf("cannot resume a task in status %s", status))
	}
	now := s.timestamp()
	if err := s.resetRetryableSteps(ctx, id, now); err != nil {
		return ResearchTask{}, err
	}
	if task.StartedAt == nil {
		task.StartedAt = researchStringPtr(now)
	}
	task.LastFailureJSON = nil
	task.NextAttemptAt = nil
	task.LastActivityAt = researchStringPtr(now)
	message := "Collection resumed"
	task.LastProgressMessage = &message
	task.LastStage = researchStringPtr("resume")
	if s.enqueuer == nil {
		task.Status = "waiting_for_browser"
	} else {
		if task.RiverJobID == nil {
			jobID, err := s.enqueueCollection(ctx, id)
			if err != nil {
				return ResearchTask{}, err
			}
			task.RiverJobID = jobID
		}
		task.Status = "running"
	}
	if err := s.saveTask(ctx, task); err != nil {
		return ResearchTask{}, err
	}
	if _, err := s.dispatchTaskCommand(ctx, id, taskengine.CommandTypeResume,
		map[string]any{"reason": "user_resume"}); err != nil {
		return ResearchTask{}, internalError(err)
	}
	if err := s.appendEvent(ctx, id, "info", "resumed", message, "resume", nil); err != nil {
		return ResearchTask{}, err
	}
	return s.toResearchTask(task), nil
}

// Cancel cancels a non-terminal research task and its open steps.
func (s *ResearchService) Cancel(input ResearchIDInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTask{}, invalidInput("research task id is required")
	}
	ctx := context.Background()
	task, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTask{}, err
	}
	if researchIsTerminalStatus(task.Status) {
		return s.toResearchTask(task), nil
	}
	now := s.timestamp()
	if s.engine != nil {
		if _, err := s.engine.CancelTask(ctx, id); err != nil {
			if errors.Is(err, taskengine.ErrTaskNotFound) {
				return ResearchTask{}, apperr.New(apperr.CodeNotFound, "research task not found",
					apperr.WithContext(map[string]any{"id": id, "taskId": id}))
			}
			return ResearchTask{}, internalError(err)
		}
		reloaded, err := s.requireTask(ctx, id)
		if err != nil {
			return ResearchTask{}, err
		}
		task = reloaded
		// When cancel commands were persisted for active executions the task
		// stays cancel_requested until extension ACK or command timeout.
		if researchNormalizeStatus(task.Status) == "cancel_requested" {
			if s.engine != nil {
				_ = s.engine.EmitResearchTaskUpdated(ctx, id)
			}
			return s.toResearchTask(task), nil
		}
	} else if task.Status != "cancelled" {
		task.Status = "cancelled"
		if task.CompletedAt == nil {
			task.CompletedAt = researchStringPtr(now)
		}
		task.LastActivityAt = researchStringPtr(now)
		if err := s.saveTask(ctx, task); err != nil {
			return ResearchTask{}, err
		}
	}
	steps, err := s.research.ListSteps(ctx, id)
	if err != nil {
		return ResearchTask{}, internalError(err)
	}
	for i := range steps {
		step := steps[i]
		if researchIsTerminalStatus(step.Status) {
			continue
		}
		step.Status = "cancelled"
		if step.CompletedAt == nil {
			step.CompletedAt = researchStringPtr(now)
		}
		if err := s.research.UpdateStep(ctx, step); err != nil {
			return ResearchTask{}, internalError(err)
		}
	}
	if err := s.appendEvent(ctx, id, "info", "cancelled", "Task cancelled", "cancel", nil); err != nil {
		return ResearchTask{}, err
	}
	updated, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTask{}, err
	}
	if s.engine != nil {
		_ = s.engine.EmitResearchTaskUpdated(ctx, id)
	}
	return s.toResearchTask(updated), nil
}

// Retry retries a failed/blocked/scheduled/waiting/partial task. Mode "resume"
// preserves chunks; mode "rerun" purges stored collection chunks.
func (s *ResearchService) Retry(input ResearchRetryInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTask{}, invalidInput("research task id is required")
	}
	ctx := context.Background()
	task, err := s.requireTask(ctx, id)
	if err != nil {
		return ResearchTask{}, err
	}
	status := researchNormalizeStatus(task.Status)
	switch status {
	case "failed", "blocked", "retry_scheduled", "waiting_for_browser", "partial":
	default:
		return ResearchTask{}, invalidInput(fmt.Sprintf("cannot retry a %s research task", status))
	}
	mode := strings.TrimSpace(input.Mode)
	if mode == "" {
		mode = "resume"
	}
	if mode != "resume" && mode != "rerun" {
		return ResearchTask{}, invalidInput(fmt.Sprintf("unsupported retry mode: %s", input.Mode))
	}
	steps, err := s.research.ListSteps(ctx, id)
	if err != nil {
		return ResearchTask{}, internalError(err)
	}
	retryableSteps := make([]repositories.ResearchTaskStepRecord, 0, len(steps))
	for _, step := range steps {
		if !strings.HasPrefix(step.Name, researchCollectionStepPrefix) {
			continue
		}
		stepStatus := researchNormalizeStatus(step.Status)
		if stepStatus == "failed" || stepStatus == "blocked" ||
			stepStatus == "retry_scheduled" || stepStatus == "waiting_for_browser" ||
			(status == "retry_scheduled" && stepStatus == "pending") {
			retryableSteps = append(retryableSteps, step)
		}
	}
	if len(retryableSteps) == 0 {
		return ResearchTask{}, invalidInput(
			"the task has no failed, blocked, scheduled or waiting collection step to retry")
	}
	now := s.timestamp()
	task.AttemptCount = 0
	task.CompletedAt = nil
	if task.StartedAt == nil {
		task.StartedAt = researchStringPtr(now)
	}
	task.LastFailureJSON = nil
	task.NextAttemptAt = nil
	task.LastActivityAt = researchStringPtr(now)
	for i := range retryableSteps {
		step := retryableSteps[i]
		step.Status = "pending"
		step.StartedAt = nil
		step.CompletedAt = nil
		step.Error = nil
		step.ErrorCode = nil
		step.FailureJSON = nil
		step.OutputJSON = nil
		step.RetryCount++
		if err := s.research.UpdateStep(ctx, step); err != nil {
			return ResearchTask{}, internalError(err)
		}
		if mode == "rerun" {
			platform := strings.TrimPrefix(step.Name, researchCollectionStepPrefix)
			if _, err := s.db.ExecContext(ctx,
				"DELETE FROM collection_result_batches WHERE task_id = ? AND platform = ?",
				id, platform); err != nil {
				return ResearchTask{}, internalError(err)
			}
		}
	}
	message := "Retrying collection from checkpoint"
	switch {
	case mode == "rerun":
		message = "Rerunning collection from start"
	case status == "blocked":
		message = "Retrying after the platform block was handled"
	}
	task.LastProgressMessage = &message
	task.LastStage = researchStringPtr("retry")
	if s.enqueuer == nil {
		task.Status = "waiting_for_browser"
	} else {
		jobID, err := s.enqueueCollection(ctx, id)
		if err != nil {
			return ResearchTask{}, err
		}
		task.RiverJobID = jobID
		task.Status = "running"
	}
	if err := s.saveTask(ctx, task); err != nil {
		return ResearchTask{}, err
	}
	if err := s.appendEvent(ctx, id, "info", "progress", message, "retry", nil); err != nil {
		return ResearchTask{}, err
	}
	return s.toResearchTask(task), nil
}

// RerunStep resets one failed/completed step and re-queues the task.
func (s *ResearchService) RerunStep(input ResearchRerunStepInput) (ResearchTaskStep, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTaskStep{}, err
	}
	taskID := strings.TrimSpace(input.TaskID)
	stepID := strings.TrimSpace(input.StepID)
	if taskID == "" || stepID == "" {
		return ResearchTaskStep{}, invalidInput("taskId and stepId are required")
	}
	ctx := context.Background()
	task, err := s.requireTask(ctx, taskID)
	if err != nil {
		return ResearchTaskStep{}, err
	}
	status := researchNormalizeStatus(task.Status)
	if status == "running" {
		return ResearchTaskStep{}, invalidInput("cannot rerun a step while the task is still collecting; pause or cancel it first")
	}
	steps, err := s.research.ListSteps(ctx, taskID)
	if err != nil {
		return ResearchTaskStep{}, internalError(err)
	}
	var target *repositories.ResearchTaskStepRecord
	collectSteps := make([]repositories.ResearchTaskStepRecord, 0)
	for i := range steps {
		step := steps[i]
		if step.ID == stepID {
			copy := step
			target = &copy
		}
		if strings.HasPrefix(step.Name, researchCollectionStepPrefix) {
			collectSteps = append(collectSteps, step)
		}
	}
	if target == nil {
		return ResearchTaskStep{}, apperr.New(apperr.CodeInvalidInput,
			fmt.Sprintf("research step not found: %s", stepID),
			apperr.WithContext(map[string]any{"reason": "not_found", "taskId": taskID, "stepId": stepID}))
	}
	targetStatus := researchNormalizeStatus(target.Status)
	if targetStatus != "failed" && targetStatus != "completed" {
		return ResearchTaskStep{}, invalidInput(fmt.Sprintf(
			"only failed or completed steps can be rerun (step %q is %s)", target.Name, targetStatus))
	}
	isCollectStep := strings.HasPrefix(target.Name, researchCollectionStepPrefix)
	if !isCollectStep {
		for _, step := range collectSteps {
			if researchNormalizeStatus(step.Status) != "completed" {
				return ResearchTaskStep{}, invalidInput(fmt.Sprintf(
					"cannot rerun %q before every collection step completed", target.Name))
			}
		}
	}
	now := s.timestamp()
	if researchIsTerminalStatus(task.Status) {
		task.CompletedAt = nil
		if task.StartedAt == nil {
			task.StartedAt = researchStringPtr(now)
		}
	}
	task.AttemptCount = 0
	task.LastFailureJSON = nil
	task.NextAttemptAt = nil
	task.LastActivityAt = researchStringPtr(now)
	message := fmt.Sprintf("Rerunning step %s", target.Name)
	task.LastProgressMessage = &message
	task.LastStage = researchStringPtr(target.Name)
	if s.enqueuer == nil {
		task.Status = "waiting_for_browser"
	} else {
		jobID, err := s.enqueueCollection(ctx, taskID)
		if err != nil {
			return ResearchTaskStep{}, err
		}
		task.RiverJobID = jobID
		task.Status = "running"
	}
	if err := s.saveTask(ctx, task); err != nil {
		return ResearchTaskStep{}, err
	}
	target.Status = "pending"
	target.StartedAt = nil
	target.CompletedAt = nil
	target.Error = nil
	target.ErrorCode = nil
	target.FailureJSON = nil
	target.OutputJSON = nil
	target.RetryCount++
	if err := s.research.UpdateStep(ctx, *target); err != nil {
		return ResearchTaskStep{}, internalError(err)
	}
	if isCollectStep {
		platform := strings.TrimPrefix(target.Name, researchCollectionStepPrefix)
		if _, err := s.db.ExecContext(ctx,
			"DELETE FROM collection_result_batches WHERE task_id = ? AND platform = ?",
			taskID, platform); err != nil {
			return ResearchTaskStep{}, internalError(err)
		}
	}
	if err := s.appendEvent(ctx, taskID, "info", "progress", message, target.Name, nil); err != nil {
		return ResearchTaskStep{}, err
	}
	updated, err := s.research.GetStep(ctx, stepID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ResearchTaskStep{}, internalError(fmt.Errorf("research step disappeared after rerun: %s", stepID))
		}
		return ResearchTaskStep{}, internalError(err)
	}
	return s.toResearchTaskStep(updated), nil
}

// Update renames a research task.
func (s *ResearchService) Update(input ResearchUpdateInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchTask{}, invalidInput("research task id is required")
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return ResearchTask{}, invalidInput("name must not be empty")
	}
	ctx := context.Background()
	if _, err := s.requireTask(ctx, id); err != nil {
		return ResearchTask{}, err
	}
	rec, err := s.research.UpdateTaskName(ctx, id, name)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ResearchTask{}, apperr.New(apperr.CodeNotFound, "research task not found",
				apperr.WithContext(map[string]any{"id": id, "taskId": id}))
		}
		return ResearchTask{}, internalError(err)
	}
	if s.engine != nil {
		_ = s.engine.EmitResearchTaskUpdated(ctx, id)
	}
	return s.toResearchTask(rec), nil
}

// UpdateTaskName is an alias for Update.
func (s *ResearchService) UpdateTaskName(input ResearchUpdateInput) (ResearchTask, error) {
	return s.Update(input)
}

// Delete deletes a research task and its execution records.
func (s *ResearchService) Delete(input ResearchIDInput) (ResearchDeleteOutput, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchDeleteOutput{}, err
	}
	id := strings.TrimSpace(input.ID)
	if id == "" {
		return ResearchDeleteOutput{}, invalidInput("research task id is required")
	}
	deleted, err := s.deleteResearchTasks(context.Background(), []string{id})
	if err != nil {
		return ResearchDeleteOutput{}, err
	}
	return ResearchDeleteOutput{Deleted: deleted > 0}, nil
}

// DeleteTasks permanently deletes one or more tasks with their execution
// records while preserving collected listings and observations.
func (s *ResearchService) DeleteTasks(input ResearchDeleteTasksInput) (ResearchDeleteTasksOutput, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchDeleteTasksOutput{}, err
	}
	if len(input.IDs) == 0 {
		return ResearchDeleteTasksOutput{}, invalidInput("at least one research task id is required")
	}
	if len(input.IDs) > 500 {
		return ResearchDeleteTasksOutput{}, invalidInput("at most 500 research tasks can be deleted at once")
	}
	ids := make([]string, 0, len(input.IDs))
	seen := make(map[string]struct{}, len(input.IDs))
	for _, raw := range input.IDs {
		id := strings.TrimSpace(raw)
		if id == "" {
			return ResearchDeleteTasksOutput{}, invalidInput("research task ids must not be empty")
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	deleted, err := s.deleteResearchTasks(context.Background(), ids)
	if err != nil {
		return ResearchDeleteTasksOutput{}, err
	}
	return ResearchDeleteTasksOutput{Deleted: deleted}, nil
}

func (s *ResearchService) deleteResearchTasks(ctx context.Context, ids []string) (int, error) {
	existing := make([]string, 0, len(ids))
	for _, id := range ids {
		rec, err := s.research.GetResearchTask(ctx, id)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			return 0, internalError(err)
		}
		if !researchIsTerminalStatus(rec.Status) && s.engine != nil {
			if _, err := s.engine.CancelTask(ctx, id); err != nil &&
				!errors.Is(err, taskengine.ErrTaskNotFound) {
				return 0, internalError(err)
			}
		}
		existing = append(existing, id)
	}
	if len(existing) == 0 {
		return 0, nil
	}
	deleted, err := s.research.DeleteTasks(ctx, existing)
	if err != nil {
		return 0, internalError(err)
	}
	return deleted, nil
}

type reviewListingRow struct {
	ListingID    string
	ProductID    sql.NullString
	PlatformID   string
	Title        string
	URL          string
	PlatformName sql.NullString
}

func (s *ResearchService) loadListingForReviews(ctx context.Context, listingID string) (reviewListingRow, bool, error) {
	var row reviewListingRow
	err := s.db.QueryRowContext(ctx, `SELECT l.id, l.product_id, l.platform_id, l.title, l.url, p.name
		FROM product_listings l LEFT JOIN platforms p ON p.id = l.platform_id
		WHERE l.id = ?`, listingID).Scan(
		&row.ListingID, &row.ProductID, &row.PlatformID, &row.Title, &row.URL, &row.PlatformName,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return reviewListingRow{}, false, nil
		}
		return reviewListingRow{}, false, err
	}
	return row, true, nil
}

func (s *ResearchService) startReviewCollectionTask(ctx context.Context, row reviewListingRow) (ResearchTask, error) {
	listingID := strings.TrimSpace(row.ListingID)
	listingURL := strings.TrimSpace(row.URL)
	if listingURL == "" {
		return ResearchTask{}, apperr.New(apperr.CodeInvalidInput,
			fmt.Sprintf("LISTING_URL_MISSING: listing %s has no URL to collect reviews from", listingID),
			apperr.WithContext(map[string]any{"listingId": listingID}))
	}
	platform := strings.ToLower(strings.TrimSpace(row.PlatformName.String))
	if platform == "" {
		platform = strings.ToLower(strings.TrimSpace(row.PlatformID))
	}
	title := strings.TrimSpace(row.Title)
	if title == "" {
		title = listingID
	}
	task, err := s.CreateTask(ResearchTaskInput{
		Goal:      "Reviews: " + title,
		Platforms: []string{platform},
		Mode:      "reviews",
		URL:       listingURL,
	})
	if err != nil {
		return ResearchTask{}, err
	}
	return s.StartTask(ResearchIDInput{ID: task.ID})
}

// CollectReviews starts a reviews-mode collection task for a listing owned by
// a product.
func (s *ResearchService) CollectReviews(input ResearchCollectReviewsInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	productID := strings.TrimSpace(input.ProductID)
	listingID := strings.TrimSpace(input.ListingID)
	if productID == "" || listingID == "" {
		return ResearchTask{}, invalidInput("productId and listingId are required")
	}
	ctx := context.Background()
	row, found, err := s.loadListingForReviews(ctx, listingID)
	if err != nil {
		return ResearchTask{}, internalError(err)
	}
	if !found || strings.TrimSpace(row.ProductID.String) != productID {
		return ResearchTask{}, apperr.New(apperr.CodeInvalidInput,
			fmt.Sprintf("LISTING_NOT_FOUND: listing %s does not belong to product %s", listingID, productID),
			apperr.WithContext(map[string]any{"productId": productID, "listingId": listingID}))
	}
	var exists int
	if err := s.db.QueryRowContext(ctx, "SELECT 1 FROM products WHERE id = ?", productID).Scan(&exists); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ResearchTask{}, apperr.New(apperr.CodeInvalidInput,
				fmt.Sprintf("PRODUCT_NOT_FOUND: product %s does not exist", productID),
				apperr.WithContext(map[string]any{"productId": productID}))
		}
		return ResearchTask{}, internalError(err)
	}
	return s.startReviewCollectionTask(ctx, row)
}

// CollectListingReviews starts a reviews-mode collection task directly for a
// persisted listing, without requiring it to belong to a product.
func (s *ResearchService) CollectListingReviews(input ResearchCollectListingReviewsInput) (ResearchTask, error) {
	if err := s.requireRepo(); err != nil {
		return ResearchTask{}, err
	}
	listingID := strings.TrimSpace(input.ListingID)
	if listingID == "" {
		return ResearchTask{}, invalidInput("listingId is required")
	}
	ctx := context.Background()
	row, found, err := s.loadListingForReviews(ctx, listingID)
	if err != nil {
		return ResearchTask{}, internalError(err)
	}
	if !found {
		return ResearchTask{}, apperr.New(apperr.CodeInvalidInput,
			fmt.Sprintf("LISTING_NOT_FOUND: listing %s does not exist", listingID),
			apperr.WithContext(map[string]any{"listingId": listingID}))
	}
	return s.startReviewCollectionTask(ctx, row)
}
