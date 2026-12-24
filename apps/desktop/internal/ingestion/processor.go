package ingestion

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/luozhouyang/openscout/apps/desktop/internal/domains/data"
)

// ProcessorOptions configures a durable ingestion Processor.
type ProcessorOptions struct {
	DB            *sql.DB
	Now           func() time.Time
	NewID         func(prefix string) string
	MaxRetries    int
	RetryBase     time.Duration
	LeaseDuration time.Duration
}

var _ IngestionPipeline = (*Processor)(nil)

// Processor implements IngestionPipeline with CAS leases, bounded retries,
// dead-lettering, record-level isolation and task convergence.
type Processor struct {
	db            *sql.DB
	now           func() time.Time
	newID         func(prefix string) string
	maxRetries    int
	retryBase     time.Duration
	leaseDuration time.Duration
	owner         string
	store         recordStore
}

// NewProcessor creates a durable ingestion pipeline processor.
func NewProcessor(opts ProcessorOptions) *Processor {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	newID := opts.NewID
	if newID == nil {
		newID = ingestionNewID
	}
	maxRetries := opts.MaxRetries
	if maxRetries <= 0 {
		maxRetries = defaultMaxRetries
	}
	retryBase := opts.RetryBase
	if retryBase <= 0 {
		retryBase = defaultRetryBaseDelay
	}
	leaseDuration := opts.LeaseDuration
	if leaseDuration <= 0 {
		leaseDuration = defaultLeaseDuration
	}
	p := &Processor{
		db:            opts.DB,
		now:           now,
		newID:         newID,
		maxRetries:    maxRetries,
		retryBase:     retryBase,
		leaseDuration: leaseDuration,
	}
	p.owner = newID("ingest")
	p.store = newSQLStore(newID)
	return p
}

func (p *Processor) nowUTC() time.Time { return p.now().UTC() }

func (p *Processor) nowISO() string {
	return p.nowUTC().Format(defaultISO)
}

func (p *Processor) claimBatch(ctx context.Context, batchID string) (bool, *batchRow, error) {
	if p == nil || p.db == nil {
		return false, nil, errors.New("ingestion: processor database is not configured")
	}
	nowISO := p.nowISO()
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return false, nil, fmt.Errorf("ingestion: begin claim tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var (
		status         string
		retryCount     int
		nextRetryAt    sql.NullString
		leaseOwner     sql.NullString
		leaseExpiresAt sql.NullString
		taskID         string
		attemptID      string
	)
	err = tx.QueryRowContext(ctx, `
		SELECT status, retry_count, next_retry_at, lease_owner, lease_expires_at, task_id, attempt_id
		  FROM collection_result_batches WHERE id = ?`, batchID).
		Scan(&status, &retryCount, &nextRetryAt, &leaseOwner, &leaseExpiresAt, &taskID, &attemptID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil, ErrBatchNotFound
		}
		return false, nil, fmt.Errorf("ingestion: load batch for claim: %w", err)
	}
	if isTerminalBatchStatus(status) {
		return false, &batchRow{ID: batchID, TaskID: taskID, AttemptID: attemptID, Status: status, RetryCount: retryCount}, nil
	}
	switch status {
	case StatusProcessing:
		if leaseExpiresAt.Valid && isAfterISO(leaseExpiresAt.String, nowISO) {
			return false, nil, ErrBatchLeaseHeld
		}
	case StatusPending, StatusReceived:
		if nextRetryAt.Valid && isAfterISO(nextRetryAt.String, nowISO) {
			return false, nil, fmt.Errorf("%w until %s", ErrRetryPending, nextRetryAt.String)
		}
	default:
		return false, &batchRow{ID: batchID, TaskID: taskID, AttemptID: attemptID, Status: status, RetryCount: retryCount}, nil
	}

	takeover := status == StatusProcessing
	newRetryCount := retryCount
	if takeover {
		newRetryCount++
	}
	leaseExpires := p.nowUTC().Add(p.leaseDuration).Format(defaultISO)
	result, err := tx.ExecContext(ctx, `
		UPDATE collection_result_batches
		   SET status = ?,
		       lease_owner = ?,
		       lease_expires_at = ?,
		       retry_count = ?,
		       error_code = NULL,
		       error_message = NULL
		 WHERE id = ? AND status = ?`,
		StatusProcessing, p.owner, leaseExpires, newRetryCount, batchID, status)
	if err != nil {
		return false, nil, fmt.Errorf("ingestion: claim batch: %w", err)
	}
	if affected, _ := result.RowsAffected(); affected != 1 {
		return false, nil, ErrBatchLeaseHeld
	}
	if err := tx.Commit(); err != nil {
		return false, nil, fmt.Errorf("ingestion: commit claim: %w", err)
	}
	return true, &batchRow{
		ID: batchID, Status: StatusProcessing, RetryCount: newRetryCount,
		LeaseOwner:     sql.NullString{String: p.owner, Valid: true},
		LeaseExpiresAt: sql.NullString{String: leaseExpires, Valid: true},
	}, nil
}

// ProcessBatch claims and processes one persisted batch. Terminal batches are
// idempotently skipped. A transient failure schedules a retry with exponential
// backoff and returns an error wrapping ErrRetryPending; exhausting the retry
// budget transitions the batch to dead_letter and returns ErrDeadLetter.
func (p *Processor) ProcessBatch(ctx context.Context, batchID string) (*BatchProcessResult, error) {
	batchID = strings.TrimSpace(batchID)
	if batchID == "" {
		return nil, errors.New("ingestion: batch id is required")
	}
	claimed, minimal, err := p.claimBatch(ctx, batchID)
	if err != nil {
		if errors.Is(err, ErrRetryPending) {
			result := &BatchProcessResult{BatchID: batchID, Status: StatusPending}
			if row, loadErr := loadBatchRow(ctx, p.db, batchID); loadErr == nil {
				result.Status = row.Status
				result.RetryCount = row.RetryCount
				if row.NextRetryAt.Valid {
					result.NextRetryAt = row.NextRetryAt.String
				}
			} else {
				result.NextRetryAt = strings.TrimSpace(strings.TrimPrefix(err.Error(), ErrRetryPending.Error()+": until "))
			}
			return result, err
		}
		return nil, err
	}
	if !claimed {
		status := StatusFailed
		if minimal != nil {
			status = minimal.Status
		}
		result := &BatchProcessResult{
			BatchID:        batchID,
			Status:         status,
			AlreadyHandled: isTerminalBatchStatus(status),
		}
		if result.AlreadyHandled && minimal != nil {
			if err := p.convergeTask(ctx, minimal, p.nowISO()); err != nil {
				return result, err
			}
		}
		return result, nil
	}

	batch, err := loadBatchRow(ctx, p.db, batchID)
	if err != nil {
		_ = p.scheduleRetry(ctx, &batchRow{ID: batchID, Status: StatusProcessing}, err, &BatchProcessResult{BatchID: batchID})
		return nil, err
	}
	result := &BatchProcessResult{BatchID: batch.ID, Status: StatusProcessing}
	nowISO := p.nowISO()

	if strings.TrimSpace(batch.Platform) == "" || batch.SchemaVersion != 1 {
		code := CodeInvalidSchema
		message := fmt.Sprintf("unsupported stored schema version %d", batch.SchemaVersion)
		if strings.TrimSpace(batch.Platform) == "" {
			code = CodeUnsupportedPlatform
			message = "stored batch is missing platform"
		}
		if err := p.failBatch(ctx, batch, code, message, nowISO, result); err != nil {
			return result, err
		}
		return result, nil
	}

	observedAt, collectedAt := resolveBatchTimes(batch, nowISO)
	platformID, marketID, err := p.resolveBatchIDs(ctx, batch, nowISO)
	if err != nil {
		return p.handleTransient(ctx, batch, result, fmt.Errorf("resolve batch context: %w", err), nowISO)
	}
	env := recordEnv{
		platformID:   platformID,
		marketID:     marketID,
		platformName: strings.ToLower(strings.TrimSpace(batch.Platform)),
		now:          nowISO,
		observedAt:   observedAt,
		collectedAt:  collectedAt,
	}

	rawRecords, err := loadRawRecords(ctx, p.db, batch.ID)
	if err != nil {
		return p.handleTransient(ctx, batch, result, err, nowISO)
	}
	parseCtx := parseContext{
		platform:    batch.Platform,
		pageURL:     strings.TrimSpace(batch.PageURL.String),
		observedAt:  observedAt,
		collectedAt: collectedAt,
	}
	preparedRecords := make([]*preparedRecord, 0, len(rawRecords))
	for _, raw := range rawRecords {
		rawRecord := raw
		if strings.TrimSpace(rawRecord.Action) == "" {
			rawRecord.Action = batch.Action.String
		}
		preparedRecords = append(preparedRecords, parsePreparedRecord(rawRecord, parseCtx))
	}
	attachDeduplicatedCanonical(preparedRecords)

	for _, prepared := range preparedRecords {
		if prepared.recordErr != nil {
			result.ErrorCount++
			result.ProcessedCount++
			result.RecordErrors = append(result.RecordErrors, *prepared.recordErr)
			continue
		}
		tx, err := p.db.BeginTx(ctx, nil)
		if err != nil {
			return p.handleTransient(ctx, batch, result, fmt.Errorf("begin record tx: %w", err), nowISO)
		}
		processErr := p.store.processRecordTx(ctx, tx, batch, prepared.raw, prepared, env)
		if processErr != nil {
			_ = tx.Rollback()
			diagnostic, recordLevel := classifyRecordError(processErr, prepared.raw.RecordIndex)
			if recordLevel {
				result.ErrorCount++
				result.ProcessedCount++
				result.RecordErrors = append(result.RecordErrors, diagnostic)
				continue
			}
			return p.handleTransient(ctx, batch, result, processErr, nowISO)
		}
		if err := tx.Commit(); err != nil {
			return p.handleTransient(ctx, batch, result, fmt.Errorf("commit record tx: %w", err), nowISO)
		}
		result.SuccessCount++
		result.ProcessedCount++
	}

	status := StatusProcessed
	errorCode := ""
	errorMessage := ""
	if result.ErrorCount > 0 {
		if result.SuccessCount > 0 {
			status = StatusPartiallyProcessed
		} else {
			status = StatusFailed
		}
		errorCode = result.RecordErrors[0].Code
		encoded, err := json.Marshal(result.RecordErrors)
		if err == nil {
			errorMessage = string(encoded)
		} else {
			errorMessage = result.RecordErrors[0].Message
		}
	}
	if err := p.finishBatch(ctx, batch, status, errorCode, errorMessage, nowISO); err != nil {
		return p.handleTransient(ctx, batch, result, err, nowISO)
	}
	result.Status = status
	if err := p.convergeTask(ctx, batch, nowISO); err != nil {
		return result, err
	}
	return result, nil
}

func resolveBatchTimes(batch *batchRow, nowISO string) (string, string) {
	observedAt := firstNonEmpty(batch.ExtractedAt.String, batch.CollectedAt.String, nowISO)
	if truncated := data.TruncateToSecond(observedAt); truncated != "" {
		observedAt = truncated
	} else {
		observedAt = nowISO
	}
	collectedAt := firstNonEmpty(batch.CollectedAt.String, batch.ExtractedAt.String, nowISO)
	if truncated := data.TruncateToSecond(collectedAt); truncated != "" {
		collectedAt = truncated
	} else {
		collectedAt = nowISO
	}
	return observedAt, collectedAt
}

func (p *Processor) resolveBatchIDs(ctx context.Context, batch *batchRow, nowISO string) (string, string, error) {
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = tx.Rollback() }()
	platformID, err := EnsurePlatformTx(ctx, tx, batch.Platform, nowISO)
	if err != nil {
		return "", "", err
	}
	marketID := ""
	var payloadJSON sql.NullString
	err = tx.QueryRowContext(ctx, `SELECT payload_json FROM tasks WHERE id = ?`, batch.TaskID).
		Scan(&payloadJSON)
	if err == nil && payloadJSON.Valid && strings.TrimSpace(payloadJSON.String) != "" {
		var decoded struct {
			Input struct {
				MarketID string `json:"marketId"`
			} `json:"input"`
			MarketID string `json:"marketId"`
		}
		if json.Unmarshal([]byte(payloadJSON.String), &decoded) == nil {
			market := firstNonEmpty(decoded.Input.MarketID, decoded.MarketID)
			if market != "" {
				marketID, err = EnsureMarketTx(ctx, tx, market, nowISO)
				if err != nil {
					return "", "", err
				}
			}
		}
	} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", "", err
	}
	if err := tx.Commit(); err != nil {
		return "", "", err
	}
	return platformID, marketID, nil
}

func classifyRecordError(err error, recordIndex int) (RecordError, bool) {
	var failure *recordFailure
	if errors.As(err, &failure) {
		return RecordError{RecordIndex: recordIndex, Code: failure.Code, Message: failure.Message}, true
	}
	if isConstraintSQLError(err) {
		return RecordError{RecordIndex: recordIndex, Code: CodeDatabaseConstraint, Message: err.Error()}, true
	}
	var transient *transientFailure
	if errors.As(err, &transient) {
		return RecordError{}, false
	}
	if IsTransientSQLError(err) {
		return RecordError{}, false
	}
	// Unclassified storage errors are treated as transient unless explicitly
	// marked as record-level failures.
	return RecordError{}, false
}

func (p *Processor) finishBatch(
	ctx context.Context,
	batch *batchRow,
	status, errorCode, errorMessage, nowISO string,
) error {
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("ingestion: begin finish tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE collection_result_batches
		   SET status = ?, processed_at = ?, lease_owner = NULL, lease_expires_at = NULL,
		       next_retry_at = NULL,
		       error_code = NULLIF(?, ''), error_message = NULLIF(?, '')
		 WHERE id = ?`,
		status, nowISO, errorCode, errorMessage, batch.ID); err != nil {
		return fmt.Errorf("ingestion: finish batch: %w", err)
	}
	if strings.TrimSpace(batch.ExecutionID) != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE task_executions
			   SET last_heartbeat_at = ?, updated_at = ?
			 WHERE id = ?`, nowISO, nowISO, batch.ExecutionID); err != nil {
			return fmt.Errorf("ingestion: touch execution: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("ingestion: commit finish batch: %w", err)
	}
	return nil
}

func (p *Processor) failBatch(
	ctx context.Context,
	batch *batchRow,
	errorCode, errorMessage, nowISO string,
	result *BatchProcessResult,
) error {
	if err := p.finishBatch(ctx, batch, StatusFailed, errorCode, errorMessage, nowISO); err != nil {
		_, transientErr := p.handleTransient(ctx, batch, result, err, nowISO)
		return transientErr
	}
	result.Status = StatusFailed
	return p.convergeTask(ctx, batch, nowISO)
}

func (p *Processor) handleTransient(
	ctx context.Context,
	batch *batchRow,
	result *BatchProcessResult,
	cause error,
	nowISO string,
) (*BatchProcessResult, error) {
	if result == nil {
		result = &BatchProcessResult{BatchID: batch.ID}
	}
	retryCount := batch.RetryCount + 1
	errorCode := CodeDatabaseTransient
	errorMessage := cause.Error()
	if isConstraintSQLError(cause) {
		errorCode = CodeDatabaseConstraint
	}
	if retryCount >= p.maxRetries {
		tx, err := p.db.BeginTx(ctx, nil)
		if err == nil {
			_, err = tx.ExecContext(ctx, `
				UPDATE collection_result_batches
				   SET status = ?, retry_count = ?, lease_owner = NULL, lease_expires_at = NULL,
				       next_retry_at = NULL, error_code = ?, error_message = ?
				 WHERE id = ?`,
				StatusDeadLetter, retryCount, errorCode, errorMessage, batch.ID)
			if err == nil {
				err = tx.Commit()
			} else {
				_ = tx.Rollback()
			}
		}
		if err != nil {
			return result, fmt.Errorf("ingestion: mark dead letter: %w", err)
		}
		result.Status = StatusDeadLetter
		result.RetryCount = retryCount
		deadLetterErr := fmt.Errorf("%w: %s", ErrDeadLetter, cause.Error())
		if convErr := p.convergeTask(ctx, batch, nowISO); convErr != nil {
			return result, errors.Join(deadLetterErr, convErr)
		}
		return result, deadLetterErr
	}
	delay := p.retryBase * time.Duration(1<<uint(retryCount-1))
	nextRetryAt := p.nowUTC().Add(delay).Format(defaultISO)
	tx, err := p.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE collection_result_batches
		   SET status = ?, retry_count = ?, next_retry_at = ?,
		       lease_owner = NULL, lease_expires_at = NULL,
		       processed_at = NULL, error_code = ?, error_message = ?
		 WHERE id = ?`,
		StatusPending, retryCount, nextRetryAt, errorCode, errorMessage, batch.ID); err != nil {
		return result, fmt.Errorf("ingestion: schedule retry: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return result, fmt.Errorf("ingestion: commit retry schedule: %w", err)
	}
	result.Status = StatusPending
	result.RetryCount = retryCount
	result.NextRetryAt = nextRetryAt
	return result, fmt.Errorf("%w: %s", ErrRetryPending, cause.Error())
}

func (p *Processor) scheduleRetry(
	ctx context.Context,
	batch *batchRow,
	cause error,
	result *BatchProcessResult,
) error {
	_, err := p.handleTransient(ctx, batch, result, cause, p.nowISO())
	return err
}

// convergedStatus* are the task/attempt statuses written by ConvergeTask.
const (
	convergedStatusCompleted = "completed"
	convergedStatusPartial   = "partial"
	convergedStatusFailed    = "failed"
)

// ConvergeTask recomputes and persists a task's terminal state from all
// persisted result batches and active executions. It is the single convergence
// implementation shared by the ingestion pipeline and task engine.
//
// The task only converges once every batch is terminal and no execution is
// still active. Failure/dead_letter batches take precedence over record-level
// partial batches, and all-processed batches complete the task. Existing
// terminal states are recomputed when stronger failure evidence arrives, but
// cancelled tasks are never overwritten. cancel_requested and paused tasks are
// owned by their own lifecycle handlers and are left untouched.
func ConvergeTask(ctx context.Context, db *sql.DB, taskID, nowISO string) (bool, error) {
	if db == nil {
		return false, errors.New("ingestion: convergence database is not configured")
	}
	taskID = strings.TrimSpace(taskID)
	if taskID == "" {
		return false, nil
	}
	if strings.TrimSpace(nowISO) == "" {
		nowISO = time.Now().UTC().Format(defaultISO)
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("ingestion: begin convergence tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	converged, err := convergeTaskTx(ctx, tx, taskID, nowISO)
	if err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("ingestion: commit task convergence: %w", err)
	}
	return converged, nil
}

func convergenceSeverity(status string) int {
	switch status {
	case convergedStatusCompleted:
		return 1
	case convergedStatusPartial:
		return 2
	case convergedStatusFailed:
		return 3
	default:
		return 0
	}
}

func convergeTaskTx(ctx context.Context, tx *sql.Tx, taskID, nowISO string) (bool, error) {
	var (
		taskStatus  string
		oldCode     sql.NullString
		oldMessage  sql.NullString
		completedAt sql.NullString
	)
	err := tx.QueryRowContext(ctx, `
		SELECT status, error_code, error_message, completed_at
		  FROM tasks WHERE id = ?`, taskID).
		Scan(&taskStatus, &oldCode, &oldMessage, &completedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("ingestion: lookup task for convergence: %w", err)
	}
	switch taskStatus {
	case "cancelled", "cancel_requested", "paused":
		return false, nil
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT status, COUNT(*) FROM collection_result_batches
		 WHERE task_id = ? GROUP BY status`, taskID)
	if err != nil {
		return false, fmt.Errorf("ingestion: list task batch statuses: %w", err)
	}
	nonTerminal := 0
	anyFailure := false
	anyPartial := false
	for rows.Next() {
		var status string
		var count int
		if err := rows.Scan(&status, &count); err != nil {
			rows.Close()
			return false, fmt.Errorf("ingestion: scan task batch status: %w", err)
		}
		if !isTerminalBatchStatus(status) {
			nonTerminal += count
		}
		switch status {
		case StatusFailed, StatusDeadLetter:
			anyFailure = true
		case StatusPartiallyProcessed:
			anyPartial = true
		}
	}
	if err := rows.Close(); err != nil {
		return false, fmt.Errorf("ingestion: close task batch statuses: %w", err)
	}
	if err := rows.Err(); err != nil {
		return false, fmt.Errorf("ingestion: iterate task batch statuses: %w", err)
	}
	if nonTerminal > 0 {
		return false, nil
	}

	var activeExecutions int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM task_executions
		 WHERE task_id = ? AND execution_type <> 'task'
		   AND status IN ('pending', 'dispatched', 'accepted', 'running', 'cancel_requested')`,
		taskID).Scan(&activeExecutions); err != nil {
		return false, fmt.Errorf("ingestion: count active executions: %w", err)
	}
	if activeExecutions > 0 {
		return false, nil
	}

	finalStatus := convergedStatusCompleted
	sourceStatus := ""
	switch {
	case anyFailure:
		finalStatus = convergedStatusFailed
		sourceStatus = StatusFailed
	case anyPartial:
		finalStatus = convergedStatusPartial
		sourceStatus = StatusPartiallyProcessed
	}
	errorCode := ""
	errorMessage := ""
	if sourceStatus != "" {
		var code, message sql.NullString
		if finalStatus == convergedStatusFailed {
			err = tx.QueryRowContext(ctx, `
				SELECT error_code, error_message FROM collection_result_batches
				 WHERE task_id = ? AND status IN ('failed', 'dead_letter')
				 ORDER BY received_at ASC, rowid ASC LIMIT 1`, taskID).Scan(&code, &message)
		} else {
			err = tx.QueryRowContext(ctx, `
				SELECT error_code, error_message FROM collection_result_batches
				 WHERE task_id = ? AND status = ?
				 ORDER BY received_at ASC, rowid ASC LIMIT 1`, taskID, StatusPartiallyProcessed).Scan(&code, &message)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return false, fmt.Errorf("ingestion: load convergence diagnostics: %w", err)
		}
		errorCode = code.String
		errorMessage = message.String
	}

	// Never downgrade stronger terminal evidence (e.g. a completed state must
	// not hide a later failure/partial batch, but a handler-set failed state is
	// not erased by all-processed batches either).
	oldSeverity := convergenceSeverity(taskStatus)
	newSeverity := convergenceSeverity(finalStatus)
	if oldSeverity > newSeverity {
		return false, nil
	}
	changed := taskStatus != finalStatus ||
		oldCode.String != errorCode || oldMessage.String != errorMessage ||
		(newSeverity > 0 && !completedAt.Valid)
	if !changed {
		return false, nil
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE tasks
		   SET status = ?, progress = 1, completed_at = COALESCE(completed_at, ?),
		       error_code = NULLIF(?, ''), error_message = NULLIF(?, ''),
		       last_activity_at = ?, heartbeat_at = ?, updated_at = ?
		 WHERE id = ? AND status NOT IN ('cancelled', 'cancel_requested', 'paused')`,
		finalStatus, nowISO, errorCode, errorMessage, nowISO, nowISO, nowISO, taskID); err != nil {
		return false, fmt.Errorf("ingestion: converge task: %w", err)
	}

	var attemptID string
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM task_attempts WHERE task_id = ?
		 ORDER BY attempt_number DESC LIMIT 1`, taskID).Scan(&attemptID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return false, fmt.Errorf("ingestion: lookup latest attempt for convergence: %w", err)
	}
	if attemptID != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE task_attempts
			   SET status = ?, completed_at = COALESCE(completed_at, ?),
			       error_code = NULLIF(?, ''), error_message = NULLIF(?, '')
			 WHERE id = ? AND status != 'cancelled'`,
			finalStatus, nowISO, errorCode, errorMessage, attemptID); err != nil {
			return false, fmt.Errorf("ingestion: converge task attempt: %w", err)
		}
	}
	return true, nil
}

// convergeTask moves the owning task and attempt to a terminal state once all
// batches for the task are terminal and no collection execution is active.
func (p *Processor) convergeTask(ctx context.Context, batch *batchRow, nowISO string) error {
	if batch == nil || strings.TrimSpace(batch.TaskID) == "" {
		return nil
	}
	_, err := ConvergeTask(ctx, p.db, batch.TaskID, nowISO)
	return err
}
