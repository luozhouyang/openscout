package collection

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ingestion"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
)

// Compatibility handlers for the non-desktop-managed message families
// (quick/session/social) plus command ACK persistence. Quick and session
// payloads are persisted through the same durable ingestion receiver/processor
// as collect.result, while social batches are written transactionally into the
// social tables. These handlers never fabricate a desktop research Task in the
// UI sense: compat task rows use type "quick"/"session" and deterministic ids.

const (
	compatErrorInvalidPayload  = "INVALID_PAYLOAD"
	compatErrorPersistenceFail = "PERSISTENCE_FAILED"
	compatErrorInvalidBatch    = "INVALID_BATCH"
	compatTaskTypeQuick        = "quick"
	compatTaskTypeSession      = "session"
)

var (
	errCompatInvalid = errors.New("collection: invalid compatibility payload")

	quickIDPattern   = regexp.MustCompile(`^quick:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	sessionIDPattern = regexp.MustCompile(`^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	compatPlatforms  = map[string]bool{"etsy": true, "temu": true, "amazon": true}
)

func compatStableID(prefix, key string) string {
	sum := sha256.Sum256([]byte(key))
	return prefix + "-" + hex.EncodeToString(sum[:12])
}

func validCompatURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	return parsed.Scheme == "https" && parsed.Host != ""
}

// ---------------------------------------------------------------------------
// Outbound ACK helpers
// ---------------------------------------------------------------------------

func (r *Runner) sendCompatAck(msgType, correlationID string, payload any) {
	if r == nil {
		return
	}
	envelope, err := newEnvelope(msgType, correlationID, payload)
	if err != nil {
		return
	}
	transport := r.transportSnapshot()
	if transport == nil {
		return
	}
	_ = transport.Send(envelope)
}

type quickCollectAckPayload struct {
	QuickID   string `json:"quickId"`
	Status    string `json:"status"`
	Retryable bool   `json:"retryable"`
	ErrorCode string `json:"errorCode,omitempty"`
	Message   string `json:"message,omitempty"`
}

type sessionCollectAckPayload struct {
	SessionID  string `json:"sessionId"`
	BatchIndex int    `json:"batchIndex"`
	Status     string `json:"status"`
	Retryable  bool   `json:"retryable"`
	ErrorCode  string `json:"errorCode,omitempty"`
	Message    string `json:"message,omitempty"`
}

type socialCaptureAckPayload struct {
	BatchID   string `json:"batchId"`
	Status    string `json:"status"`
	Retryable bool   `json:"retryable"`
	ErrorCode string `json:"errorCode,omitempty"`
	Message   string `json:"message,omitempty"`
}

// ---------------------------------------------------------------------------
// Quick capture compatibility
// ---------------------------------------------------------------------------

type quickRequestPayload struct {
	QuickID    string `json:"quickId"`
	Platform   string `json:"platform"`
	URL        string `json:"url"`
	PageURL    string `json:"pageUrl"`
	TargetKind string `json:"targetKind"`
	Title      string `json:"title,omitempty"`
}

type quickCollectPayload struct {
	QuickID      string            `json:"quickId"`
	Platform     string            `json:"platform"`
	Action       string            `json:"action"`
	TargetKind   string            `json:"targetKind"`
	URL          string            `json:"url"`
	PageURL      string            `json:"pageUrl"`
	Records      []json.RawMessage `json:"records"`
	ExtractedAt  string            `json:"extractedAt"`
	Warnings     []string          `json:"warnings"`
	Completeness float64           `json:"completeness"`
	Title        string            `json:"title,omitempty"`
}

// HandleQuick handles collect.quick.request and collect.quick from the
// extension. Both reply with collect.quick.ack and keep the ack idempotent.
func (r *Runner) HandleQuick(ctx context.Context, env channel.MessageEnvelope) error {
	if r == nil || r.db == nil {
		return errors.New("collection: database is not configured")
	}
	switch env.Type {
	case "collect.quick.request":
		return r.handleQuickRequest(ctx, env)
	case "collect.quick":
		return r.handleQuickCollect(ctx, env)
	default:
		return fmt.Errorf("%w: unsupported quick message type %q", channel.ErrInvalidMessage, env.Type)
	}
}

func (r *Runner) handleQuickRequest(ctx context.Context, env channel.MessageEnvelope) error {
	var payload quickRequestPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		r.sendCompatAck("collect.quick.ack", "", quickCollectAckPayload{
			Status: "rejected", Retryable: false, ErrorCode: compatErrorInvalidPayload,
			Message: "collect.quick.request payload is not valid JSON",
		})
		return nil
	}
	payload.QuickID = strings.TrimSpace(payload.QuickID)
	payload.Platform = strings.ToLower(strings.TrimSpace(payload.Platform))
	payload.URL = strings.TrimSpace(payload.URL)
	payload.PageURL = strings.TrimSpace(payload.PageURL)
	if !quickIDPattern.MatchString(payload.QuickID) || !compatPlatforms[payload.Platform] ||
		!validCompatURL(payload.URL) || !validCompatURL(payload.PageURL) {
		r.sendCompatAck("collect.quick.ack", payload.QuickID, quickCollectAckPayload{
			QuickID: payload.QuickID, Status: "rejected", Retryable: false,
			ErrorCode: compatErrorInvalidPayload,
			Message:   "collect.quick.request is missing a valid quickId, platform, url or pageUrl",
		})
		return nil
	}
	stored, err := json.Marshal(payload)
	if err != nil {
		stored = []byte("{}")
	}
	now := r.timestamp()
	_, err = r.db.ExecContext(ctx, `
		INSERT INTO tasks (
			id, type, name, status, priority, input_json, config_json,
			payload_json, progress, created_at, updated_at, last_activity_at
		) VALUES (?, ?, ?, 'accepted', 0, '{}', '{}', ?, 0, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			last_activity_at = excluded.last_activity_at,
			updated_at = excluded.updated_at`,
		payload.QuickID, compatTaskTypeQuick, "Quick add", string(stored), now, now, now)
	if err != nil {
		r.sendCompatAck("collect.quick.ack", payload.QuickID, quickCollectAckPayload{
			QuickID: payload.QuickID, Status: "rejected", Retryable: true,
			ErrorCode: compatErrorPersistenceFail, Message: "Failed to persist quick request",
		})
		return nil
	}
	r.sendCompatAck("collect.quick.ack", payload.QuickID, quickCollectAckPayload{
		QuickID: payload.QuickID, Status: "accepted", Retryable: false,
	})
	return nil
}

func (r *Runner) handleQuickCollect(ctx context.Context, env channel.MessageEnvelope) error {
	var payload quickCollectPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		quickID := readQuickIDFallback(env)
		r.sendCompatAck("collect.quick.ack", quickID, quickCollectAckPayload{
			QuickID: quickID, Status: "rejected", Retryable: false,
			ErrorCode: compatErrorInvalidPayload,
			Message:   "collect.quick payload is not valid JSON",
		})
		return nil
	}
	payload.QuickID = strings.TrimSpace(payload.QuickID)
	payload.Platform = strings.ToLower(strings.TrimSpace(payload.Platform))
	payload.Action = strings.TrimSpace(payload.Action)
	payload.URL = strings.TrimSpace(payload.URL)
	payload.PageURL = strings.TrimSpace(payload.PageURL)
	if !quickIDPattern.MatchString(payload.QuickID) || !compatPlatforms[payload.Platform] ||
		(payload.Action != "listing_detail" && payload.Action != "search") ||
		!validCompatURL(payload.URL) || !validCompatURL(payload.PageURL) ||
		len(payload.Records) != 1 || !allJSONObjects(payload.Records) {
		r.sendCompatAck("collect.quick.ack", payload.QuickID, quickCollectAckPayload{
			QuickID: payload.QuickID, Status: "rejected", Retryable: false,
			ErrorCode: compatErrorInvalidPayload,
			Message:   "collect.quick payload failed contract validation",
		})
		return nil
	}
	extractedAt := strings.TrimSpace(payload.ExtractedAt)
	if extractedAt == "" {
		extractedAt = r.timestamp()
	}
	_, _, err := r.ingestCompatBatch(ctx, compatBatchInput{
		TaskID:      payload.QuickID,
		TaskType:    compatTaskTypeQuick,
		Platform:    payload.Platform,
		Action:      payload.Action,
		PageURL:     payload.PageURL,
		ExtractedAt: extractedAt,
		Warnings:    payload.Warnings,
		Records:     payload.Records,
		PageIndex:   0,
		ChunkIndex:  0,
		IsFinal:     true,
		PayloadJSON: string(env.Data),
	})
	if err != nil {
		r.sendCompatAck("collect.quick.ack", payload.QuickID, quickCollectAckPayload{
			QuickID: payload.QuickID, Status: "rejected",
			Retryable: !errors.Is(err, ingestion.ErrValidation),
			ErrorCode: compatErrorPersistenceFail,
			Message:   truncateCompatMessage(err.Error()),
		})
		return nil
	}
	r.sendCompatAck("collect.quick.ack", payload.QuickID, quickCollectAckPayload{
		QuickID: payload.QuickID, Status: "accepted", Retryable: false,
	})
	return nil
}

func readQuickIDFallback(env channel.MessageEnvelope) string {
	if env.CorrelationID != "" {
		return env.CorrelationID
	}
	var probe struct {
		QuickID string `json:"quickId"`
	}
	_ = json.Unmarshal(env.Data, &probe)
	return strings.TrimSpace(probe.QuickID)
}

func allJSONObjects(records []json.RawMessage) bool {
	for _, raw := range records {
		trimmed := strings.TrimSpace(string(raw))
		if trimmed == "" || trimmed[0] != '{' || !json.Valid(raw) {
			return false
		}
	}
	return true
}

func truncateCompatMessage(value string) string {
	value = strings.TrimSpace(value)
	if len(value) > 500 {
		return value[:500]
	}
	return value
}

// ---------------------------------------------------------------------------
// Session capture compatibility
// ---------------------------------------------------------------------------

type sessionCollectPayload struct {
	SessionID    string            `json:"sessionId"`
	Platform     string            `json:"platform"`
	Query        string            `json:"query,omitempty"`
	PageURL      string            `json:"pageUrl"`
	BatchIndex   *int              `json:"batchIndex"`
	Records      []json.RawMessage `json:"records"`
	ExtractedAt  string            `json:"extractedAt"`
	AuthState    string            `json:"authState,omitempty"`
	Warnings     []string          `json:"warnings"`
	Completeness float64           `json:"completeness"`
	Done         bool              `json:"done"`
}

// HandleSession handles collect.session batches and acknowledges each batch
// with collect.session.ack. Replayed batches hit the ingestion idempotency
// key (execution_id, page_index, batchIndex) and return accepted again.
func (r *Runner) HandleSession(ctx context.Context, env channel.MessageEnvelope) error {
	if r == nil || r.db == nil {
		return errors.New("collection: database is not configured")
	}
	var payload sessionCollectPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		sessionID := readSessionIDFallback(env)
		r.sendCompatAck("collect.session.ack", sessionID, sessionCollectAckPayload{
			SessionID: sessionID, Status: "rejected", Retryable: false,
			ErrorCode: compatErrorInvalidPayload,
			Message:   "collect.session payload is not valid JSON",
		})
		return nil
	}
	payload.SessionID = strings.TrimSpace(payload.SessionID)
	payload.Platform = strings.ToLower(strings.TrimSpace(payload.Platform))
	payload.PageURL = strings.TrimSpace(payload.PageURL)
	batchIndex := 0
	if payload.BatchIndex != nil {
		batchIndex = *payload.BatchIndex
	}
	valid := sessionIDPattern.MatchString(payload.SessionID) &&
		compatPlatforms[payload.Platform] &&
		validCompatURL(payload.PageURL) &&
		payload.BatchIndex != nil && batchIndex >= 0 &&
		len(payload.Records) <= 100 &&
		allJSONObjects(payload.Records) &&
		(len(payload.Records) > 0 || payload.Done)
	if !valid {
		r.sendCompatAck("collect.session.ack", payload.SessionID, sessionCollectAckPayload{
			SessionID: payload.SessionID, BatchIndex: batchIndex,
			Status: "rejected", Retryable: false,
			ErrorCode: compatErrorInvalidPayload,
			Message:   "collect.session payload failed contract validation",
		})
		return nil
	}
	extractedAt := strings.TrimSpace(payload.ExtractedAt)
	if extractedAt == "" {
		extractedAt = r.timestamp()
	}
	_, _, err := r.ingestCompatBatch(ctx, compatBatchInput{
		TaskID:      payload.SessionID,
		TaskType:    compatTaskTypeSession,
		Platform:    payload.Platform,
		Action:      "search",
		PageURL:     payload.PageURL,
		ExtractedAt: extractedAt,
		AuthState:   payload.AuthState,
		Warnings:    payload.Warnings,
		Records:     payload.Records,
		PageIndex:   0,
		ChunkIndex:  batchIndex,
		IsFinal:     payload.Done,
		PayloadJSON: string(env.Data),
	})
	if err != nil {
		r.sendCompatAck("collect.session.ack", payload.SessionID, sessionCollectAckPayload{
			SessionID: payload.SessionID, BatchIndex: batchIndex, Status: "rejected",
			Retryable: !errors.Is(err, ingestion.ErrValidation),
			ErrorCode: compatErrorPersistenceFail,
			Message:   truncateCompatMessage(err.Error()),
		})
		return nil
	}
	r.sendCompatAck("collect.session.ack", payload.SessionID, sessionCollectAckPayload{
		SessionID: payload.SessionID, BatchIndex: batchIndex,
		Status: "accepted", Retryable: false,
	})
	return nil
}

func readSessionIDFallback(env channel.MessageEnvelope) string {
	if env.CorrelationID != "" {
		return env.CorrelationID
	}
	var probe struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(env.Data, &probe)
	return strings.TrimSpace(probe.SessionID)
}

// ---------------------------------------------------------------------------
// Shared ingestion compatibility path
// ---------------------------------------------------------------------------

type compatBatchInput struct {
	TaskID      string
	TaskType    string
	Platform    string
	Action      string
	PageURL     string
	ExtractedAt string
	AuthState   string
	Warnings    []string
	Records     []json.RawMessage
	PageIndex   int
	ChunkIndex  int
	IsFinal     bool
	PayloadJSON string
}

func (r *Runner) ensureCompatContext(ctx context.Context, in compatBatchInput) (string, string, error) {
	now := r.timestamp()
	payloadJSON := strings.TrimSpace(in.PayloadJSON)
	if payloadJSON == "" {
		payloadJSON = "{}"
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", "", fmt.Errorf("collection: begin compat context: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO tasks (
			id, type, name, status, priority, input_json, config_json,
			payload_json, progress, created_at, updated_at, last_activity_at
		) VALUES (?, ?, ?, 'running', 0, '{}', '{}', ?, 0, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			payload_json = excluded.payload_json,
			last_activity_at = excluded.last_activity_at,
			updated_at = excluded.updated_at`,
		in.TaskID, in.TaskType, compatTaskName(in.TaskType), payloadJSON, now, now, now); err != nil {
		return "", "", fmt.Errorf("collection: ensure compat task: %w", err)
	}
	desiredAttempt := compatStableID("att", in.TaskID)
	if _, err := tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO task_attempts (id, task_id, attempt_number, status, created_at, started_at)
		VALUES (?, ?, 1, 'running', ?, ?)`, desiredAttempt, in.TaskID, now, now); err != nil {
		return "", "", fmt.Errorf("collection: ensure compat attempt: %w", err)
	}
	var attemptID string
	if err := tx.QueryRowContext(ctx, `
		SELECT id FROM task_attempts WHERE task_id = ? ORDER BY attempt_number DESC LIMIT 1`,
		in.TaskID).Scan(&attemptID); err != nil {
		return "", "", fmt.Errorf("collection: load compat attempt: %w", err)
	}
	desiredExecution := compatStableID("exec", in.TaskID)
	if _, err := tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO task_executions (
			id, task_id, attempt_id, execution_type, platform, collector_type,
			status, created_at, updated_at, started_at, last_heartbeat_at
		) VALUES (?, ?, ?, 'collection', ?, ?, 'running', ?, ?, ?, ?)`,
		desiredExecution, in.TaskID, attemptID, in.Platform, in.TaskType, now, now, now, now); err != nil {
		return "", "", fmt.Errorf("collection: ensure compat execution: %w", err)
	}
	if err := tx.QueryRowContext(ctx, `
		SELECT id FROM task_executions
		WHERE task_id = ? AND platform = ? AND execution_type = 'collection'
		ORDER BY created_at DESC, rowid DESC LIMIT 1`, in.TaskID, in.Platform).Scan(&desiredExecution); err != nil {
		return "", "", fmt.Errorf("collection: load compat execution: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", "", fmt.Errorf("collection: commit compat context: %w", err)
	}
	return attemptID, desiredExecution, nil
}

func compatTaskName(taskType string) string {
	switch taskType {
	case compatTaskTypeQuick:
		return "Quick add"
	case compatTaskTypeSession:
		return "Session capture"
	default:
		return "Extension capture"
	}
}

func (r *Runner) finishCompatTask(ctx context.Context, taskID, attemptID, executionID string) error {
	now := r.timestamp()
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("collection: begin finish compat task: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE task_executions
		SET status = 'completed', completed_at = COALESCE(completed_at, ?),
		    last_heartbeat_at = ?, updated_at = ?
		WHERE id = ?`, now, now, now, executionID); err != nil {
		return fmt.Errorf("collection: finish compat execution: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE tasks
		SET status = 'completed', progress = 1,
		    completed_at = COALESCE(completed_at, ?),
		    last_activity_at = ?, updated_at = ?
		WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
		now, now, now, taskID); err != nil {
		return fmt.Errorf("collection: finish compat task: %w", err)
	}
	if attemptID != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE task_attempts
			SET status = 'completed', completed_at = COALESCE(completed_at, ?)
			WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled')`,
			now, attemptID); err != nil {
			return fmt.Errorf("collection: finish compat attempt: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("collection: commit finish compat task: %w", err)
	}
	return nil
}

func (r *Runner) ingestCompatBatch(ctx context.Context, in compatBatchInput) (int, bool, error) {
	if r == nil || r.db == nil || r.receiver == nil || r.processor == nil {
		return 0, false, errors.New("collection: ingestion pipeline is not configured")
	}
	attemptID, executionID, err := r.ensureCompatContext(ctx, in)
	if err != nil {
		return 0, false, err
	}
	records := in.Records
	if records == nil {
		records = []json.RawMessage{}
	}
	warnings := in.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	extractedAt := strings.TrimSpace(in.ExtractedAt)
	if extractedAt == "" {
		extractedAt = r.timestamp()
	}
	receipt, err := r.receiver.Receive(ctx, ingestion.ResultBatch{
		TaskID:        in.TaskID,
		AttemptID:     attemptID,
		ExecutionID:   executionID,
		Platform:      in.Platform,
		CollectorType: in.TaskType,
		Action:        in.Action,
		PageIndex:     in.PageIndex,
		ChunkIndex:    in.ChunkIndex,
		SchemaVersion: 1,
		Records:       records,
		PageURL:       in.PageURL,
		ExtractedAt:   extractedAt,
		CollectedAt:   extractedAt,
		AuthState:     in.AuthState,
		Warnings:      warnings,
		IsFinal:       in.IsFinal,
	})
	if err != nil {
		return 0, false, err
	}
	ingested := 0
	if receipt.Duplicate {
		switch receipt.Status {
		case ingestion.StatusProcessed, ingestion.StatusPartiallyProcessed,
			ingestion.StatusFailed, ingestion.StatusDeadLetter:
		default:
			result, processErr := r.processor.ProcessBatch(ctx, receipt.BatchID)
			if result != nil {
				ingested = result.SuccessCount
			}
			if processErr != nil &&
				!errors.Is(processErr, ingestion.ErrRetryPending) &&
				!errors.Is(processErr, ingestion.ErrDeadLetter) &&
				!errors.Is(processErr, ingestion.ErrBatchLeaseHeld) {
				return 0, true, processErr
			}
		}
		if in.IsFinal {
			if err := r.finishCompatTask(ctx, in.TaskID, attemptID, executionID); err != nil {
				return ingested, true, err
			}
		}
		return ingested, true, nil
	}
	result, processErr := r.processor.ProcessBatch(ctx, receipt.BatchID)
	if result != nil {
		ingested = result.SuccessCount
	}
	if processErr != nil &&
		!errors.Is(processErr, ingestion.ErrRetryPending) &&
		!errors.Is(processErr, ingestion.ErrDeadLetter) &&
		!errors.Is(processErr, ingestion.ErrBatchLeaseHeld) {
		return ingested, false, processErr
	}
	if in.IsFinal {
		if err := r.finishCompatTask(ctx, in.TaskID, attemptID, executionID); err != nil {
			return ingested, false, err
		}
	}
	return ingested, false, nil
}

// ---------------------------------------------------------------------------
// Social capture compatibility
// ---------------------------------------------------------------------------

type socialAuthorPayload struct {
	ExternalID     string `json:"externalId"`
	Handle         string `json:"handle"`
	DisplayName    string `json:"displayName"`
	AvatarURL      string `json:"avatarUrl"`
	Bio            string `json:"bio"`
	ProfileURL     string `json:"profileUrl"`
	FollowerCount  *int   `json:"followerCount"`
	FollowingCount *int   `json:"followingCount"`
	PostCount      *int   `json:"postCount"`
	IsVerified     *bool  `json:"isVerified"`
	JoinedAt       string `json:"joinedAt"`
}

type socialEngagementPayload struct {
	ViewCount    *int     `json:"viewCount"`
	LikeCount    *int     `json:"likeCount"`
	CommentCount *int     `json:"commentCount"`
	ShareCount   *int     `json:"shareCount"`
	SaveCount    *int     `json:"saveCount"`
	RepostCount  *int     `json:"repostCount"`
	QuoteCount   *int     `json:"quoteCount"`
	Score        *int     `json:"score"`
	UpvoteRatio  *float64 `json:"upvoteRatio"`
}

type socialProvenancePayload struct {
	AccessMethod string `json:"accessMethod"`
	Provider     string `json:"provider"`
	SourceURL    string `json:"sourceUrl"`
	AuthState    string `json:"authState"`
	CapturedAt   string `json:"capturedAt"`
}

type socialRecordPayload struct {
	SchemaVersion int                      `json:"schemaVersion"`
	CaptureID     string                   `json:"captureId"`
	Platform      string                   `json:"platform"`
	ExternalID    string                   `json:"externalId"`
	Kind          string                   `json:"kind"`
	URL           string                   `json:"url"`
	Title         string                   `json:"title"`
	Text          string                   `json:"text"`
	Language      string                   `json:"language"`
	Author        *socialAuthorPayload     `json:"author"`
	PublishedAt   string                   `json:"publishedAt"`
	Metrics       *socialEngagementPayload `json:"metrics"`
	Hashtags      []string                 `json:"hashtags"`
	Mentions      []string                 `json:"mentions"`
	Media         []json.RawMessage        `json:"media"`
	ProductLinks  []string                 `json:"productLinks"`
	Attributes    map[string]any           `json:"attributes"`
	Provenance    *socialProvenancePayload `json:"provenance"`
	Raw           json.RawMessage          `json:"raw"`
}

type socialCommentPayload struct {
	SchemaVersion  int                      `json:"schemaVersion"`
	CaptureID      string                   `json:"captureId"`
	Platform       string                   `json:"platform"`
	PostExternalID string                   `json:"postExternalId"`
	ExternalID     string                   `json:"externalId"`
	ParentExternal string                   `json:"parentExternalId"`
	Text           string                   `json:"text"`
	Language       string                   `json:"language"`
	Author         *socialAuthorPayload     `json:"author"`
	Metrics        *socialEngagementPayload `json:"metrics"`
	PublishedAt    string                   `json:"publishedAt"`
	Provenance     *socialProvenancePayload `json:"provenance"`
}

type socialSessionMetadata struct {
	Query   string `json:"query"`
	Subject *struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	} `json:"subject"`
}

type socialBatchPayload struct {
	BatchID    string                 `json:"batchId"`
	TaskID     string                 `json:"taskId"`
	SessionID  string                 `json:"sessionId"`
	Platform   string                 `json:"platform"`
	Mode       string                 `json:"mode"`
	BatchIndex *int                   `json:"batchIndex"`
	Records    []socialRecordPayload  `json:"records"`
	Comments   []socialCommentPayload `json:"comments"`
	Done       bool                   `json:"done"`
	Warnings   []string               `json:"warnings"`
	CapturedAt string                 `json:"capturedAt"`
	PageURL    string                 `json:"pageUrl"`
	Session    *socialSessionMetadata `json:"session"`
}

type socialStatusPayload struct {
	TaskID    string          `json:"taskId"`
	Status    string          `json:"status"`
	Progress  json.RawMessage `json:"progress"`
	ErrorCode string          `json:"errorCode"`
	Message   string          `json:"message"`
}

// HandleSocial handles social.capture.batch and social.capture.status from the
// extension. Batches are persisted into social_ingest_runs/posts/comments/
// metrics transactionally and acknowledged with social.capture.ack.
func (r *Runner) HandleSocial(ctx context.Context, env channel.MessageEnvelope) error {
	if r == nil || r.db == nil {
		return errors.New("collection: database is not configured")
	}
	switch env.Type {
	case "social.capture.batch":
		return r.handleSocialBatch(ctx, env)
	case "social.capture.status":
		return r.handleSocialStatus(ctx, env)
	default:
		return fmt.Errorf("%w: unsupported social message type %q", channel.ErrInvalidMessage, env.Type)
	}
}

func (r *Runner) handleSocialBatch(ctx context.Context, env channel.MessageEnvelope) error {
	var payload socialBatchPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		r.sendCompatAck("social.capture.ack", "", socialCaptureAckPayload{
			Status: "rejected", Retryable: false, ErrorCode: compatErrorInvalidPayload,
			Message: "social.capture.batch payload is not valid JSON",
		})
		return nil
	}
	payload.BatchID = strings.TrimSpace(payload.BatchID)
	payload.TaskID = strings.TrimSpace(payload.TaskID)
	payload.SessionID = strings.TrimSpace(payload.SessionID)
	payload.Platform = strings.ToLower(strings.TrimSpace(payload.Platform))
	payload.Mode = strings.ToLower(strings.TrimSpace(payload.Mode))
	if payload.Mode == "" {
		if payload.TaskID != "" {
			payload.Mode = "task"
		} else {
			payload.Mode = "session"
		}
	}
	valid := payload.BatchID != "" &&
		payload.Platform != "" &&
		(payload.Mode == "task" || payload.Mode == "session") &&
		((payload.TaskID != "" && payload.SessionID == "") ||
			(payload.SessionID != "" && payload.TaskID == "")) &&
		len(payload.Records) <= 100 && len(payload.Comments) <= 500 &&
		(len(payload.Records) > 0 || len(payload.Comments) > 0 || payload.Done)
	if valid {
		for _, record := range payload.Records {
			if record.Platform != "" && strings.ToLower(record.Platform) != payload.Platform ||
				strings.TrimSpace(record.ExternalID) == "" || strings.TrimSpace(record.URL) == "" {
				valid = false
				break
			}
		}
	}
	if valid {
		for _, comment := range payload.Comments {
			if comment.Platform != "" && strings.ToLower(comment.Platform) != payload.Platform ||
				strings.TrimSpace(comment.PostExternalID) == "" ||
				strings.TrimSpace(comment.ExternalID) == "" ||
				strings.TrimSpace(comment.Text) == "" {
				valid = false
				break
			}
		}
	}
	if !valid {
		r.sendCompatAck("social.capture.ack", payload.BatchID, socialCaptureAckPayload{
			BatchID: payload.BatchID, Status: "rejected", Retryable: false,
			ErrorCode: compatErrorInvalidPayload,
			Message:   "social.capture.batch failed contract validation",
		})
		return nil
	}
	if err := r.persistSocialBatch(ctx, &payload); err != nil {
		r.sendCompatAck("social.capture.ack", payload.BatchID, socialCaptureAckPayload{
			BatchID: payload.BatchID, Status: "rejected", Retryable: true,
			ErrorCode: compatErrorPersistenceFail,
			Message:   truncateCompatMessage(err.Error()),
		})
		return nil
	}
	r.sendCompatAck("social.capture.ack", payload.BatchID, socialCaptureAckPayload{
		BatchID: payload.BatchID, Status: "accepted", Retryable: false,
	})
	return nil
}

func (r *Runner) persistSocialBatch(ctx context.Context, payload *socialBatchPayload) error {
	now := r.timestamp()
	runID := payload.TaskID
	if runID == "" {
		runID = payload.SessionID
	}
	capturedAt := strings.TrimSpace(payload.CapturedAt)
	if capturedAt == "" {
		capturedAt = now
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("social compat: begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	batchIDs := []string{}
	postIDs := []string{}
	status := "running"
	var completedAt any
	if payload.Done {
		status = "completed"
		completedAt = now
	}
	platformsJSON, _ := json.Marshal([]string{payload.Platform})
	warnings := payload.Warnings
	if warnings == nil {
		warnings = []string{}
	}
	warningsJSON, _ := json.Marshal(warnings)
	var queryValue any
	var subjectValue any
	if payload.Session != nil {
		if q := strings.TrimSpace(payload.Session.Query); q != "" {
			queryValue = q
		}
		if payload.Session.Subject != nil && strings.TrimSpace(payload.Session.Subject.ID) != "" {
			if raw, marshalErr := json.Marshal(payload.Session.Subject); marshalErr == nil {
				subjectValue = string(raw)
			}
		}
	}
	var existingBatchIDsJSON string
	var existingPostIDsJSON string
	var existingStatus string
	err = tx.QueryRowContext(ctx,
		`SELECT batch_ids_json, post_ids_json, status FROM social_ingest_runs WHERE id = ?`, runID).
		Scan(&existingBatchIDsJSON, &existingPostIDsJSON, &existingStatus)
	switch {
	case err == nil:
		if err := json.Unmarshal([]byte(existingBatchIDsJSON), &batchIDs); err != nil {
			batchIDs = []string{}
		}
		if err := json.Unmarshal([]byte(existingPostIDsJSON), &postIDs); err != nil {
			postIDs = []string{}
		}
		for _, existing := range batchIDs {
			if existing == payload.BatchID {
				// Idempotent replay: the batch was already durably persisted.
				return nil
			}
		}
		if existingStatus != "" {
			status = "running"
			if payload.Done {
				status = "completed"
			}
		}
	case errors.Is(err, sql.ErrNoRows):
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO social_ingest_runs (
				id, kind, access_method, provider, mode, target_json, subject_json,
				adapter_version, extension_version, post_count, comment_count,
				post_ids_json, batch_ids_json, query, platforms_json,
				window_declared, status, cost_json, warnings_json, errors_json,
				started_at, completed_at, created_at
			) VALUES (?, 'user-assisted', 'user-assisted', 'chrome-extension', ?,
				NULL, ?, NULL, NULL, 0, 0, '[]', '[]', ?, ?, 0, ?, '{}', ?, '[]', ?, ?, ?)`,
			runID, payload.Mode, subjectValue, queryValue, string(platformsJSON),
			status, string(warningsJSON), capturedAt, completedAt, now); err != nil {
			return fmt.Errorf("social compat: create run: %w", err)
		}
	default:
		return fmt.Errorf("social compat: load run: %w", err)
	}

	platformID, err := ingestion.EnsurePlatformTx(ctx, tx, payload.Platform, now)
	if err != nil {
		return fmt.Errorf("social compat: ensure platform: %w", err)
	}

	for index := range payload.Records {
		record := &payload.Records[index]
		postID, err := upsertSocialRecordTx(ctx, tx, now, runID, platformID, record)
		if err != nil {
			return fmt.Errorf("social compat: persist record %d: %w", index, err)
		}
		if postID != "" {
			postIDs = appendUniqueStrings(postIDs, postID)
		}
	}
	for index := range payload.Comments {
		comment := &payload.Comments[index]
		if err := upsertSocialCommentTx(ctx, tx, now, runID, platformID, comment); err != nil {
			return fmt.Errorf("social compat: persist comment %d: %w", index, err)
		}
	}

	batchIDs = appendUniqueStrings(batchIDs, payload.BatchID)
	postIDsJSON, _ := json.Marshal(postIDs)
	batchIDsJSON, _ := json.Marshal(batchIDs)
	var postCount, commentCount int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM social_posts WHERE last_ingest_run_id = ?`, runID).Scan(&postCount); err != nil {
		return fmt.Errorf("social compat: count posts: %w", err)
	}
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM social_comments WHERE source_run_id = ?`, runID).Scan(&commentCount); err != nil {
		return fmt.Errorf("social compat: count comments: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE social_ingest_runs
		SET post_ids_json = ?, batch_ids_json = ?, post_count = ?, comment_count = ?,
		    warnings_json = ?, status = ?, completed_at = COALESCE(?, completed_at)
		WHERE id = ?`,
		string(postIDsJSON), string(batchIDsJSON), postCount, commentCount,
		string(warningsJSON), status, completedAt, runID); err != nil {
		return fmt.Errorf("social compat: update run: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("social compat: commit batch: %w", err)
	}
	return nil
}

func upsertSocialAuthorTx(
	ctx context.Context,
	tx *sql.Tx,
	now, platformID string,
	author *socialAuthorPayload,
) error {
	if author == nil || strings.TrimSpace(author.ExternalID) == "" {
		return nil
	}
	id := compatStableID("sau", platformID+":"+strings.TrimSpace(author.ExternalID))
	var handle, displayName, avatarURL, bio, profileURL, joinedAt any
	if v := strings.TrimSpace(author.Handle); v != "" {
		handle = v
	}
	if v := strings.TrimSpace(author.DisplayName); v != "" {
		displayName = v
	}
	if v := strings.TrimSpace(author.AvatarURL); v != "" {
		avatarURL = v
	}
	if v := strings.TrimSpace(author.Bio); v != "" {
		bio = v
	}
	if v := strings.TrimSpace(author.ProfileURL); v != "" {
		profileURL = v
	}
	if v := strings.TrimSpace(author.JoinedAt); v != "" {
		joinedAt = v
	}
	var isVerified any
	if author.IsVerified != nil {
		if *author.IsVerified {
			isVerified = 1
		} else {
			isVerified = 0
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO social_authors (
			id, platform_id, external_id, handle, display_name, avatar_url, bio,
			profile_url, follower_count, following_count, post_count, is_verified,
			joined_at, metadata_json, first_seen_at, last_seen_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)
		ON CONFLICT(platform_id, external_id) DO UPDATE SET
			handle = COALESCE(excluded.handle, social_authors.handle),
			display_name = COALESCE(excluded.display_name, social_authors.display_name),
			avatar_url = COALESCE(excluded.avatar_url, social_authors.avatar_url),
			bio = COALESCE(excluded.bio, social_authors.bio),
			profile_url = COALESCE(excluded.profile_url, social_authors.profile_url),
			follower_count = COALESCE(excluded.follower_count, social_authors.follower_count),
			following_count = COALESCE(excluded.following_count, social_authors.following_count),
			post_count = COALESCE(excluded.post_count, social_authors.post_count),
			is_verified = COALESCE(excluded.is_verified, social_authors.is_verified),
			joined_at = COALESCE(excluded.joined_at, social_authors.joined_at),
			last_seen_at = excluded.last_seen_at`,
		id, platformID, strings.TrimSpace(author.ExternalID), handle, displayName, avatarURL, bio,
		profileURL, author.FollowerCount, author.FollowingCount, author.PostCount, isVerified,
		joinedAt, now, now)
	if err != nil {
		return err
	}
	return nil
}

func socialAuthorColumns(author *socialAuthorPayload) (externalID, handle, displayName any, followers *int) {
	if author == nil {
		return nil, nil, nil, nil
	}
	if v := strings.TrimSpace(author.ExternalID); v != "" {
		externalID = v
	}
	if v := strings.TrimSpace(author.Handle); v != "" {
		handle = v
	}
	if v := strings.TrimSpace(author.DisplayName); v != "" {
		displayName = v
	}
	return externalID, handle, displayName, author.FollowerCount
}

func upsertSocialRecordTx(
	ctx context.Context,
	tx *sql.Tx,
	now, runID, platformID string,
	record *socialRecordPayload,
) (string, error) {
	externalID := strings.TrimSpace(record.ExternalID)
	if externalID == "" {
		return "", fmt.Errorf("%w: record externalId is required", errCompatInvalid)
	}
	if err := upsertSocialAuthorTx(ctx, tx, now, platformID, record.Author); err != nil {
		return "", err
	}
	var existingID string
	err := tx.QueryRowContext(ctx, `
		SELECT id FROM social_posts WHERE platform_id = ? AND external_id = ?`,
		platformID, externalID).Scan(&existingID)
	postID := existingID
	var title, text, language, publishedAt, authState any
	if v := strings.TrimSpace(record.Title); v != "" {
		title = v
	}
	if v := strings.TrimSpace(record.Text); v != "" {
		text = v
	}
	if v := strings.TrimSpace(record.Language); v != "" {
		language = v
	}
	if v := strings.TrimSpace(record.PublishedAt); v != "" {
		publishedAt = v
	}
	if record.Provenance != nil {
		if v := strings.TrimSpace(record.Provenance.AuthState); v != "" {
			authState = v
		}
	}
	attributesJSON := "{}"
	if len(record.Attributes) > 0 {
		if raw, marshalErr := json.Marshal(record.Attributes); marshalErr == nil {
			attributesJSON = string(raw)
		}
	}
	contentHash := ""
	if record.Raw != nil {
		sum := sha256.Sum256(record.Raw)
		contentHash = hex.EncodeToString(sum[:])
	}
	var authorExternalID, authorHandle, authorName any
	var authorFollowers *int
	if record.Author != nil {
		authorExternalID, authorHandle, authorName, authorFollowers = socialAuthorColumns(record.Author)
	}
	switch {
	case errors.Is(err, sql.ErrNoRows):
		postID = compatStableID("soc", platformID+":"+externalID)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO social_posts (
				id, platform_id, external_id, kind, url, title, text, language,
				author_external_id, author_handle, author_display_name, author_follower_count,
				last_ingest_run_id, published_at, first_seen_at, last_seen_at,
				content_hash, auth_state, attributes_json, quality_flags_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, '[]')`,
			postID, platformID, externalID, record.Kind, strings.TrimSpace(record.URL),
			title, text, language, authorExternalID, authorHandle, authorName, authorFollowers,
			runID, publishedAt, now, now, contentHash, authState, attributesJSON); err != nil {
			return "", err
		}
	case err != nil:
		return "", err
	default:
		if _, err := tx.ExecContext(ctx, `
			UPDATE social_posts SET
				kind = COALESCE(NULLIF(?, ''), kind),
				url = COALESCE(NULLIF(?, ''), url),
				title = COALESCE(?, title),
				text = COALESCE(?, text),
				language = COALESCE(?, language),
				author_external_id = COALESCE(?, author_external_id),
				author_handle = COALESCE(?, author_handle),
				author_display_name = COALESCE(?, author_display_name),
				author_follower_count = COALESCE(?, author_follower_count),
				last_ingest_run_id = ?,
				published_at = COALESCE(?, published_at),
				last_seen_at = ?,
				content_hash = COALESCE(NULLIF(?, ''), content_hash),
				auth_state = COALESCE(?, auth_state),
				attributes_json = ?,
				deleted_at = NULL
			WHERE id = ?`,
			record.Kind, strings.TrimSpace(record.URL), title, text, language,
			authorExternalID, authorHandle, authorName, authorFollowers,
			runID, publishedAt, now, contentHash, authState, attributesJSON, postID); err != nil {
			return "", err
		}
	}
	if record.Metrics != nil {
		observedAt := strings.TrimSpace(record.PublishedAt)
		if record.Provenance != nil {
			if v := strings.TrimSpace(record.Provenance.CapturedAt); v != "" {
				observedAt = v
			}
		}
		if observedAt == "" {
			observedAt = now
		}
		metricID := compatStableID("spm", postID+":"+observedAt)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO social_post_metrics (
				id, post_id, observed_at, collected_at, view_count, like_count,
				comment_count, share_count, save_count, repost_count, quote_count,
				score, upvote_ratio, source_run_id
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(post_id, observed_at) DO UPDATE SET
				collected_at = excluded.collected_at,
				view_count = COALESCE(excluded.view_count, social_post_metrics.view_count),
				like_count = COALESCE(excluded.like_count, social_post_metrics.like_count),
				comment_count = COALESCE(excluded.comment_count, social_post_metrics.comment_count),
				share_count = COALESCE(excluded.share_count, social_post_metrics.share_count),
				save_count = COALESCE(excluded.save_count, social_post_metrics.save_count),
				repost_count = COALESCE(excluded.repost_count, social_post_metrics.repost_count),
				quote_count = COALESCE(excluded.quote_count, social_post_metrics.quote_count),
				score = COALESCE(excluded.score, social_post_metrics.score),
				upvote_ratio = COALESCE(excluded.upvote_ratio, social_post_metrics.upvote_ratio),
				source_run_id = excluded.source_run_id`,
			metricID, postID, observedAt, now,
			record.Metrics.ViewCount, record.Metrics.LikeCount, record.Metrics.CommentCount,
			record.Metrics.ShareCount, record.Metrics.SaveCount, record.Metrics.RepostCount,
			record.Metrics.QuoteCount, record.Metrics.Score, record.Metrics.UpvoteRatio,
			runID); err != nil {
			return "", err
		}
	}
	return postID, nil
}

func upsertSocialCommentTx(
	ctx context.Context,
	tx *sql.Tx,
	now, runID, platformID string,
	comment *socialCommentPayload,
) error {
	postExternalID := strings.TrimSpace(comment.PostExternalID)
	externalID := strings.TrimSpace(comment.ExternalID)
	if postExternalID == "" || externalID == "" {
		return fmt.Errorf("%w: comment postExternalId/externalId is required", errCompatInvalid)
	}
	var postID string
	if err := tx.QueryRowContext(ctx, `
		SELECT id FROM social_posts WHERE platform_id = ? AND external_id = ?`,
		platformID, postExternalID).Scan(&postID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			// Comments without their parent post are skipped; the batch still
			// persists its records and the run remains inspectable.
			return nil
		}
		return err
	}
	if err := upsertSocialAuthorTx(ctx, tx, now, platformID, comment.Author); err != nil {
		return err
	}
	var authorExternalID, authorHandle, authorName any
	if comment.Author != nil {
		authorExternalID, authorHandle, authorName, _ = socialAuthorColumns(comment.Author)
	}
	var likeCount *int
	if comment.Metrics != nil {
		likeCount = comment.Metrics.LikeCount
	}
	var language, publishedAt any
	if v := strings.TrimSpace(comment.Language); v != "" {
		language = v
	}
	if v := strings.TrimSpace(comment.PublishedAt); v != "" {
		publishedAt = v
	}
	var existingID string
	err := tx.QueryRowContext(ctx, `
		SELECT id FROM social_comments WHERE platform_id = ? AND external_id = ?`,
		platformID, externalID).Scan(&existingID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		id := compatStableID("scc", platformID+":"+externalID)
		_, err = tx.ExecContext(ctx, `
			INSERT INTO social_comments (
				id, post_id, platform_id, external_id, parent_id,
				author_external_id, author_handle, author_display_name,
				text, language, like_count, published_at, collected_at, source_run_id
			) VALUES (?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, postID, platformID, externalID, strings.TrimSpace(comment.ParentExternal),
			authorExternalID, authorHandle, authorName, strings.TrimSpace(comment.Text),
			language, likeCount, publishedAt, now, runID)
		return err
	case err != nil:
		return err
	default:
		_, err = tx.ExecContext(ctx, `
			UPDATE social_comments SET
				post_id = ?,
				parent_id = COALESCE(NULLIF(?, ''), parent_id),
				author_external_id = COALESCE(?, author_external_id),
				author_handle = COALESCE(?, author_handle),
				author_display_name = COALESCE(?, author_display_name),
				text = ?,
				language = COALESCE(?, language),
				like_count = COALESCE(?, like_count),
				published_at = COALESCE(?, published_at),
				collected_at = ?,
				source_run_id = ?
			WHERE id = ?`,
			postID, strings.TrimSpace(comment.ParentExternal),
			authorExternalID, authorHandle, authorName, strings.TrimSpace(comment.Text),
			language, likeCount, publishedAt, now, runID, existingID)
		return err
	}
}

func appendUniqueStrings(values []string, value string) []string {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

func (r *Runner) handleSocialStatus(ctx context.Context, env channel.MessageEnvelope) error {
	var payload socialStatusPayload
	if err := json.Unmarshal(env.Data, &payload); err != nil {
		return fmt.Errorf("collection: decode social.capture.status: %w", err)
	}
	payload.TaskID = strings.TrimSpace(payload.TaskID)
	if payload.TaskID == "" {
		return fmt.Errorf("%w: social.capture.status is missing taskId", channel.ErrInvalidMessage)
	}
	status := ""
	switch payload.Status {
	case "accepted", "running":
		status = "running"
	case "completed", "failed", "cancelled":
		status = payload.Status
	default:
		return nil
	}
	now := r.timestamp()
	var completedAt any
	if status == "completed" || status == "failed" || status == "cancelled" {
		completedAt = now
	}
	errorsJSON := "[]"
	if status == "failed" {
		errorEntry := map[string]string{
			"code":    firstNonEmptyString(payload.ErrorCode, "CAPTURE_FAILED"),
			"message": firstNonEmptyString(payload.Message, "Social capture failed"),
		}
		if raw, err := json.Marshal([]map[string]string{errorEntry}); err == nil {
			errorsJSON = string(raw)
		}
	}
	_, err := r.db.ExecContext(ctx, `
		UPDATE social_ingest_runs
		SET status = ?,
		    completed_at = CASE WHEN ? IS NOT NULL THEN COALESCE(completed_at, ?) ELSE completed_at END,
		    error_count = CASE WHEN ? = 'failed' THEN MAX(error_count, 1) ELSE error_count END,
		    errors_json = CASE WHEN ? = 'failed' THEN ? ELSE errors_json END
		WHERE id = ?`,
		status, completedAt, completedAt, status, status, errorsJSON, payload.TaskID)
	if err != nil {
		return fmt.Errorf("collection: persist social status: %w", err)
	}
	return nil
}

func firstNonEmptyString(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

// ---------------------------------------------------------------------------
// Command ACK handling
// ---------------------------------------------------------------------------

// HandleCommandAck persists v1 command acknowledgements (task.*.ack /
// execution.command.ack) into taskengine. Repeated ACKs are idempotent.
func (r *Runner) HandleCommandAck(ctx context.Context, env channel.MessageEnvelope) error {
	return r.ackCommandPayload(ctx, env.Data)
}

// HandleBusinessMessage handles the subset of v2 Desktop-managed messages
// wired today: ResultBatch ingestion plus command ACKs. Other v2 message types
// fail explicitly until their desktop receiver is implemented.
func (r *Runner) HandleBusinessMessage(ctx context.Context, env channel.BusinessEnvelope) error {
	switch env.MessageType {
	case "result.batch":
		return r.handleResultBatch(ctx, env)
	case "task.pause.ack", "task.resume.ack", "task.cancel.ack", "execution.command.ack":
		return r.ackCommandPayload(ctx, env.Payload)
	default:
		return fmt.Errorf("%w: v2 message type %q is not wired on desktop yet", channel.ErrInvalidMessage, env.MessageType)
	}
}

func (r *Runner) ackCommandPayload(ctx context.Context, raw json.RawMessage) error {
	var payload struct {
		CommandID string `json:"commandId"`
		Status    string `json:"status"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return fmt.Errorf("collection: decode command ack: %w", err)
	}
	commandID := strings.TrimSpace(payload.CommandID)
	if commandID == "" {
		return fmt.Errorf("%w: command ack is missing commandId", channel.ErrInvalidMessage)
	}
	if r == nil || r.engine == nil {
		return errors.New("collection: task engine is not configured")
	}
	now := time.Now().UTC()
	var err error
	if strings.EqualFold(strings.TrimSpace(payload.Status), "rejected") {
		_, err = r.engine.MarkTaskCommandFailed(ctx, commandID, now)
	} else {
		_, err = r.engine.MarkTaskCommandAcked(ctx, commandID, now)
	}
	if errors.Is(err, taskengine.ErrTaskCommandNotFound) {
		return nil
	}
	return err
}
