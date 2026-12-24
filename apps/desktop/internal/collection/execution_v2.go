package collection

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ingestion"
)

// featureTransport is the optional capability negotiation surface exposed by
// channel.Server. Transports without it keep the v1 collect.task path.
type featureTransport interface {
	SupportsFeature(string) bool
}

func transportSupportsFeature(transport Transport, feature string) bool {
	if transport == nil {
		return false
	}
	negotiated, ok := transport.(featureTransport)
	if !ok || negotiated == nil {
		return false
	}
	return negotiated.SupportsFeature(feature)
}

type executionDispatchPayload struct {
	ExecutionType string         `json:"executionType"`
	Platform      string         `json:"platform"`
	CollectorType string         `json:"collectorType"`
	Action        string         `json:"action,omitempty"`
	Input         map[string]any `json:"input"`
	Config        map[string]any `json:"config"`
	LeaseMs       int            `json:"leaseMs,omitempty"`
}

// sendCollectTask dispatches one collect task over the negotiated wire
// protocol: v2 execution.dispatch when task-execution-v2 was negotiated,
// otherwise the legacy v1 collect.task envelope.
func (r *Runner) sendCollectTask(
	transport Transport,
	payload collectTaskPayload,
	executionID string,
	goal string,
) error {
	if transport == nil {
		return ErrExtensionDisconnected
	}
	if transportSupportsFeature(transport, channel.FeatureTaskExecutionV2) {
		envelope, err := r.executionDispatchEnvelope(payload, executionID, goal)
		if err != nil {
			return err
		}
		return transport.Send(envelope)
	}
	envelope, err := newEnvelope("collect.task", payload.TaskID, payload)
	if err != nil {
		return err
	}
	return transport.Send(envelope)
}

func (r *Runner) newMessageID(prefix string) string {
	if r != nil && r.newID != nil {
		return r.newID(prefix)
	}
	return defaultNewID(prefix)
}

func (r *Runner) newBusinessEnvelope(
	messageType string,
	base channel.BusinessEnvelope,
	payload any,
) (channel.BusinessEnvelope, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return channel.BusinessEnvelope{}, fmt.Errorf("collection: encode %s payload: %w", messageType, err)
	}
	return channel.BusinessEnvelope{
		ProtocolVersion: channel.BusinessProtocolVersion,
		MessageID:       r.newMessageID("msg"),
		MessageType:     messageType,
		TaskID:          base.TaskID,
		AttemptID:       base.AttemptID,
		ExecutionID:     base.ExecutionID,
		Timestamp:       r.now().UTC().Format(time.RFC3339),
		Payload:         raw,
	}, nil
}

func (r *Runner) executionDispatchEnvelope(
	collectTask collectTaskPayload,
	executionID string,
	goal string,
) (channel.BusinessEnvelope, error) {
	attemptID := strings.TrimSpace(collectTask.AttemptID)
	if attemptID == "" {
		attemptID = "local"
	}
	executionID = strings.TrimSpace(executionID)
	if executionID == "" {
		return channel.BusinessEnvelope{}, errors.New("collection: execution id is required for v2 dispatch")
	}
	action := strings.TrimSpace(collectTask.Action)
	collectorType := action
	if collectorType == "" {
		collectorType = "extension"
	}

	input := map[string]any{
		"action":   action,
		"platform": collectTask.Platform,
		"url":      collectTask.URL,
	}
	if query := strings.TrimSpace(collectTask.Query); query != "" {
		input["query"] = query
	}
	if marketID := strings.TrimSpace(collectTask.MarketID); marketID != "" {
		input["marketId"] = marketID
	}
	if currency := strings.TrimSpace(collectTask.ExpectedCurrency); currency != "" {
		input["expectedCurrency"] = currency
	}
	if trimmedGoal := strings.TrimSpace(goal); trimmedGoal != "" {
		input["goal"] = trimmedGoal
	}
	if collectTask.MaxItems > 0 {
		input["maxItems"] = collectTask.MaxItems
	}
	if collectTask.MaxPages > 0 {
		input["maxPages"] = collectTask.MaxPages
	}
	if authState := strings.TrimSpace(collectTask.ExpectedAuthState); authState != "" {
		input["expectedAuthState"] = authState
	}
	if collectTask.ClearAttention {
		input["clearAttention"] = true
	}
	if checkpoint := strings.TrimSpace(collectTask.Checkpoint); checkpoint != "" {
		input["checkpoint"] = checkpoint
	}

	config := map[string]any{
		"attemptId": attemptID,
	}
	if mode := strings.TrimSpace(collectTask.Mode); mode != "" {
		config["mode"] = mode
	}
	if collectTask.LeaseMs > 0 {
		config["leaseMs"] = collectTask.LeaseMs
	}
	if collectTask.MaxItems > 0 {
		config["maxItems"] = collectTask.MaxItems
	}
	if collectTask.MaxPages > 0 {
		config["maxPages"] = collectTask.MaxPages
	}
	if authState := strings.TrimSpace(collectTask.ExpectedAuthState); authState != "" {
		config["expectedAuthState"] = authState
	}
	if collectTask.ClearAttention {
		config["clearAttention"] = true
	}
	if checkpoint := strings.TrimSpace(collectTask.Checkpoint); checkpoint != "" {
		config["checkpoint"] = checkpoint
	}

	payload := executionDispatchPayload{
		ExecutionType: "extension",
		Platform:      collectTask.Platform,
		CollectorType: collectorType,
		Action:        action,
		Input:         input,
		Config:        config,
		LeaseMs:       collectTask.LeaseMs,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return channel.BusinessEnvelope{}, fmt.Errorf("collection: encode execution.dispatch payload: %w", err)
	}
	return channel.BusinessEnvelope{
		ProtocolVersion: channel.BusinessProtocolVersion,
		MessageID:       r.newMessageID("msg"),
		MessageType:     "execution.dispatch",
		TaskID:          collectTask.TaskID,
		AttemptID:       attemptID,
		ExecutionID:     executionID,
		Timestamp:       r.now().UTC().Format(time.RFC3339),
		Payload:         raw,
	}, nil
}

// ---------------------------------------------------------------------------
// v2 ResultBatch receiver
// ---------------------------------------------------------------------------

type resultBatchPayload struct {
	BatchID        string            `json:"batchId"`
	TaskID         string            `json:"taskId"`
	AttemptID      string            `json:"attemptId"`
	ExecutionID    string            `json:"executionId"`
	Platform       string            `json:"platform"`
	CollectorType  string            `json:"collectorType"`
	Action         string            `json:"action,omitempty"`
	PageIndex      int               `json:"pageIndex"`
	ChunkIndex     int               `json:"chunkIndex"`
	TotalChunks    *int              `json:"totalChunks,omitempty"`
	IsFinal        bool              `json:"isFinal,omitempty"`
	PageURL        string            `json:"pageUrl,omitempty"`
	ExtractedAt    string            `json:"extractedAt,omitempty"`
	CollectedAt    string            `json:"collectedAt,omitempty"`
	AuthState      string            `json:"authState,omitempty"`
	Warnings       []string          `json:"warnings,omitempty"`
	SchemaVersion  int               `json:"schemaVersion"`
	RecordCount    *int              `json:"recordCount,omitempty"`
	PayloadBytes   *int              `json:"payloadBytes,omitempty"`
	Records        []json.RawMessage `json:"records"`
	NextCheckpoint json.RawMessage   `json:"nextCheckpoint,omitempty"`
	CreatedAt      string            `json:"createdAt,omitempty"`
}

type resultBatchAckPayload struct {
	BatchID        string `json:"batchId"`
	IdempotencyKey string `json:"idempotencyKey"`
	Status         string `json:"status"`
	ReceivedAt     string `json:"receivedAt"`
}

type resultBatchRejectPayload struct {
	BatchID   string `json:"batchId"`
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

func nextCheckpointString(raw json.RawMessage) string {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return ""
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return strings.TrimSpace(typed)
	case map[string]any:
		if cursor, ok := typed["cursor"].(string); ok {
			return strings.TrimSpace(cursor)
		}
		if encoded, err := json.Marshal(typed); err == nil {
			return string(encoded)
		}
	}
	return trimmed
}

func (r *Runner) handleResultBatch(ctx context.Context, env channel.BusinessEnvelope) error {
	if r == nil || r.db == nil {
		return errors.New("collection: database is not configured")
	}
	var payload resultBatchPayload
	if err := json.Unmarshal(env.Payload, &payload); err != nil {
		return fmt.Errorf("%w: decode result.batch: %v", channel.ErrInvalidMessage, err)
	}
	payload.BatchID = strings.TrimSpace(payload.BatchID)
	if payload.BatchID == "" {
		return fmt.Errorf("%w: result.batch is missing batchId", channel.ErrInvalidMessage)
	}
	payload.TaskID = firstNonEmptyString(payload.TaskID, env.TaskID)
	payload.AttemptID = firstNonEmptyString(payload.AttemptID, env.AttemptID)
	payload.ExecutionID = firstNonEmptyString(payload.ExecutionID, env.ExecutionID)
	payload.Platform = strings.ToLower(strings.TrimSpace(payload.Platform))
	payload.CollectorType = strings.TrimSpace(payload.CollectorType)
	payload.Action = strings.TrimSpace(payload.Action)
	payload.PageURL = strings.TrimSpace(payload.PageURL)
	payload.ExtractedAt = strings.TrimSpace(payload.ExtractedAt)
	payload.CollectedAt = strings.TrimSpace(payload.CollectedAt)
	payload.AuthState = strings.TrimSpace(payload.AuthState)
	if payload.SchemaVersion <= 0 {
		payload.SchemaVersion = 1
	}
	if payload.TaskID == "" || payload.AttemptID == "" || payload.ExecutionID == "" || payload.Platform == "" {
		if err := r.rejectResultBatch(env, payload.BatchID, compatErrorInvalidBatch,
			"result.batch payload is missing required ids or platform", false); err != nil {
			return err
		}
		return nil
	}
	if payload.PageIndex < 0 || payload.ChunkIndex < 0 ||
		(payload.TotalChunks != nil && *payload.TotalChunks > 0 && payload.ChunkIndex >= *payload.TotalChunks) {
		if err := r.rejectResultBatch(env, payload.BatchID, compatErrorInvalidBatch,
			"result.batch page/chunk indexes are invalid", false); err != nil {
			return err
		}
		return nil
	}

	converted := collectResultPayload{
		TaskID:         payload.TaskID,
		Platform:       payload.Platform,
		Action:         payload.Action,
		PageURL:        payload.PageURL,
		Records:        payload.Records,
		ExtractedAt:    payload.ExtractedAt,
		Warnings:       payload.Warnings,
		PageIndex:      &payload.PageIndex,
		ChunkIndex:     &payload.ChunkIndex,
		TotalChunks:    payload.TotalChunks,
		AuthState:      payload.AuthState,
		NextCheckpoint: nextCheckpointString(payload.NextCheckpoint),
	}
	if converted.ExtractedAt == "" {
		converted.ExtractedAt = firstNonEmptyString(payload.CollectedAt, r.timestamp())
	}
	isFinal := payload.IsFinal
	if payload.TotalChunks != nil && *payload.TotalChunks > 0 && payload.ChunkIndex >= *payload.TotalChunks-1 {
		isFinal = true
	}

	ingested, receipt, processErr, receiveErr := r.ingestResult(ctx, converted, ingestParams{
		pageIndex:      payload.PageIndex,
		chunkIndex:     payload.ChunkIndex,
		batchID:        payload.BatchID,
		researchTaskID: researchTaskIDOf(payload.TaskID),
		attemptID:      payload.AttemptID,
		executionID:    payload.ExecutionID,
		collectorType:  payload.CollectorType,
		schemaVersion:  payload.SchemaVersion,
		collectedAt:    payload.CollectedAt,
		totalChunks:    payload.TotalChunks,
		isFinal:        &isFinal,
		payload:        env.Payload,
	})
	if receiveErr != nil {
		code := compatErrorPersistenceFail
		retryable := ingestion.IsTransientSQLError(receiveErr)
		if errors.Is(receiveErr, ingestion.ErrValidation) {
			code = compatErrorInvalidBatch
			retryable = false
		} else if errors.Is(receiveErr, context.Canceled) || errors.Is(receiveErr, context.DeadlineExceeded) {
			retryable = true
		}
		if err := r.rejectResultBatch(env, payload.BatchID, code, receiveErr.Error(), retryable); err != nil {
			return err
		}
		return nil
	}

	duplicate := false
	batchID := payload.BatchID
	if receipt != nil {
		duplicate = receipt.Duplicate
		if strings.TrimSpace(receipt.BatchID) != "" {
			batchID = receipt.BatchID
		}
	}
	status := "accepted"
	if duplicate {
		status = "already_received"
	}
	receivedAt := r.timestamp()
	ack := resultBatchAckPayload{
		BatchID:        payload.BatchID,
		IdempotencyKey: fmt.Sprintf("%s:%d:%d", payload.ExecutionID, payload.PageIndex, payload.ChunkIndex),
		Status:         status,
		ReceivedAt:     receivedAt,
	}
	if sendErr := r.sendResultBatchAck(env, payload, ack); sendErr == nil && batchID != "" {
		_, _ = r.db.ExecContext(ctx,
			`UPDATE collection_result_batches SET acked_at = ? WHERE id = ?`, receivedAt, batchID)
	}
	if processErr != nil &&
		!errors.Is(processErr, ingestion.ErrRetryPending) &&
		!errors.Is(processErr, ingestion.ErrDeadLetter) &&
		!errors.Is(processErr, ingestion.ErrBatchLeaseHeld) {
		return processErr
	}
	if !duplicate {
		r.recordIngestedChunk(ctx, converted, payload.PageIndex, payload.ChunkIndex, ingested)
	}
	return nil
}

func (r *Runner) sendResultBatchAck(
	env channel.BusinessEnvelope,
	payload resultBatchPayload,
	ack resultBatchAckPayload,
) error {
	transport := r.transportSnapshot()
	if transport == nil {
		return ErrExtensionDisconnected
	}
	if transportSupportsFeature(transport, channel.FeatureResultBatchV2) {
		reply, err := r.newBusinessEnvelope("result.batch.ack", env, ack)
		if err != nil {
			return err
		}
		return transport.Send(reply)
	}
	legacy := collectResultAckPayload{
		TaskID:      payload.TaskID,
		PageIndex:   payload.PageIndex,
		ChunkIndex:  payload.ChunkIndex,
		ProcessedAt: ack.ReceivedAt,
	}
	reply, err := newEnvelope("collect.result.ack", payload.TaskID, legacy)
	if err != nil {
		return err
	}
	return transport.Send(reply)
}

func (r *Runner) sendResultBatchReject(
	env channel.BusinessEnvelope,
	reject resultBatchRejectPayload,
) error {
	transport := r.transportSnapshot()
	if transport == nil {
		return ErrExtensionDisconnected
	}
	reply, err := r.newBusinessEnvelope("result.batch.reject", env, reject)
	if err != nil {
		return err
	}
	return transport.Send(reply)
}

func (r *Runner) rejectResultBatch(
	env channel.BusinessEnvelope,
	batchID string,
	code string,
	message string,
	retryable bool,
) error {
	if strings.TrimSpace(message) == "" {
		message = strings.TrimSpace(code)
	}
	if strings.TrimSpace(message) == "" {
		message = "result.batch rejected"
	}
	if err := r.sendResultBatchReject(env, resultBatchRejectPayload{
		BatchID:   batchID,
		Code:      code,
		Message:   message,
		Retryable: retryable,
	}); err != nil {
		return fmt.Errorf("collection: send result.batch.reject for %s: %w", batchID, err)
	}
	return nil
}
