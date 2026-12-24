package ingestion

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// ValidationErrorSeverity classifies validation issues.
type ValidationErrorSeverity string

const (
	SeverityFatal       ValidationErrorSeverity = "fatal"
	SeverityRecordError ValidationErrorSeverity = "record_error"
	SeverityWarning     ValidationErrorSeverity = "warning"
)

// ValidationError describes one batch or record validation failure.
type ValidationError struct {
	Code        string                  `json:"code"`
	Field       string                  `json:"field,omitempty"`
	Message     string                  `json:"message"`
	Severity    ValidationErrorSeverity `json:"severity"`
	RecordIndex *int                    `json:"recordIndex,omitempty"`
}

// ValidationWarning describes a non-fatal validation issue.
type ValidationWarning struct {
	Code        string `json:"code"`
	Field       string `json:"field,omitempty"`
	Message     string `json:"message"`
	RecordIndex *int   `json:"recordIndex,omitempty"`
}

// ValidationResult is the outcome of batch validation.
type ValidationResult struct {
	Valid    bool
	Errors   []ValidationError
	Warnings []ValidationWarning
}

// ValidationOptions configures batch validation limits.
type ValidationOptions struct {
	MaxRecords      int
	MaxBytes        int
	SupportedSchema int
}

// DefaultValidationOptions returns the ResultBatch limits from the plan.
func DefaultValidationOptions() ValidationOptions {
	return ValidationOptions{
		MaxRecords:      defaultMaxBatchRecords,
		MaxBytes:        defaultMaxBatchBytes,
		SupportedSchema: 1,
	}
}

func (o ValidationOptions) withDefaults() ValidationOptions {
	if o.MaxRecords <= 0 {
		o.MaxRecords = defaultMaxBatchRecords
	}
	if o.MaxBytes <= 0 {
		o.MaxBytes = defaultMaxBatchBytes
	}
	if o.SupportedSchema <= 0 {
		o.SupportedSchema = 1
	}
	return o
}

// HasFatal reports whether any fatal validation error exists.
func (r ValidationResult) HasFatal() bool {
	for _, issue := range r.Errors {
		if issue.Severity == SeverityFatal {
			return true
		}
	}
	return false
}

// HasRecordErrors reports whether any record-level error exists.
func (r ValidationResult) HasRecordErrors() bool {
	for _, issue := range r.Errors {
		if issue.Severity == SeverityRecordError {
			return true
		}
	}
	return false
}

// FatalErrors returns only fatal errors.
func (r ValidationResult) FatalErrors() []ValidationError {
	out := make([]ValidationError, 0, len(r.Errors))
	for _, issue := range r.Errors {
		if issue.Severity == SeverityFatal {
			out = append(out, issue)
		}
	}
	return out
}

func (r *ValidationResult) fatal(code, field, message string) {
	r.Errors = append(r.Errors, ValidationError{
		Code: code, Field: field, Message: message, Severity: SeverityFatal,
	})
	r.Valid = false
}

func (r *ValidationResult) recordError(index int, code, field, message string) {
	idx := index
	r.Errors = append(r.Errors, ValidationError{
		Code: code, Field: field, Message: message,
		Severity: SeverityRecordError, RecordIndex: &idx,
	})
	r.Valid = false
}

func (r *ValidationResult) warn(code, field, message string, index *int) {
	r.Warnings = append(r.Warnings, ValidationWarning{
		Code: code, Field: field, Message: message, RecordIndex: index,
	})
}

func validAbsoluteHTTPURL(raw string) bool {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return false
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return false
	}
	return true
}

func validISOTime(raw string) bool {
	if strings.TrimSpace(raw) == "" {
		return true
	}
	_, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(raw))
	return err == nil
}

// ValidateBatch validates ResultBatch metadata, size limits and raw record
// JSON shape. Record-level errors do not block the batch by themselves.
func ValidateBatch(batch ResultBatch, opts ValidationOptions) ValidationResult {
	opts = opts.withDefaults()
	result := ValidationResult{Valid: true, Errors: []ValidationError{}, Warnings: []ValidationWarning{}}

	if strings.TrimSpace(batch.TaskID) == "" {
		result.fatal(CodeInvalidRecord, "taskId", "taskId is required")
	}
	if strings.TrimSpace(batch.AttemptID) == "" {
		result.fatal(CodeInvalidRecord, "attemptId", "attemptId is required")
	}
	if strings.TrimSpace(batch.ExecutionID) == "" {
		result.fatal(CodeInvalidRecord, "executionId", "executionId is required")
	}
	platform := strings.ToLower(strings.TrimSpace(batch.Platform))
	if platform == "" {
		result.fatal(CodeUnsupportedPlatform, "platform", "platform is required")
	}
	schema := batch.SchemaVersion
	if schema <= 0 {
		schema = 1
	}
	if schema != opts.SupportedSchema {
		result.fatal(CodeInvalidSchema, "schemaVersion",
			fmt.Sprintf("unsupported schema version %d (supported %d)", schema, opts.SupportedSchema))
	}
	if batch.PageIndex < 0 {
		result.fatal(CodeInvalidRecord, "pageIndex", "pageIndex must be >= 0")
	}
	if batch.ChunkIndex < 0 {
		result.fatal(CodeInvalidRecord, "chunkIndex", "chunkIndex must be >= 0")
	}
	if len(batch.Records) > opts.MaxRecords {
		result.fatal(CodeBatchTooLarge, "records",
			fmt.Sprintf("record count %d exceeds limit %d", len(batch.Records), opts.MaxRecords))
	}
	payloadBytes := len(batch.Payload)
	if payloadBytes == 0 {
		payloadBytes = 2
		for index, record := range batch.Records {
			payloadBytes += len(record) + 1
			if len(record) > opts.MaxBytes {
				result.fatal(CodeBatchTooLarge, "records",
					fmt.Sprintf("record %d exceeds payload limit %d", index, opts.MaxBytes))
				break
			}
		}
	}
	if payloadBytes > opts.MaxBytes {
		result.fatal(CodeBatchTooLarge, "payload",
			fmt.Sprintf("payload size %d exceeds limit %d", payloadBytes, opts.MaxBytes))
	}
	if urlValue := strings.TrimSpace(batch.PageURL); urlValue != "" && !validAbsoluteHTTPURL(urlValue) {
		result.warn("invalid_page_url", "pageUrl", "pageUrl is not an absolute http(s) URL", nil)
	}
	if !validISOTime(batch.ExtractedAt) {
		result.warn("invalid_extracted_at", "extractedAt", "extractedAt is not an ISO-8601 timestamp", nil)
	}
	if !validISOTime(batch.CollectedAt) {
		result.warn("invalid_collected_at", "collectedAt", "collectedAt is not an ISO-8601 timestamp", nil)
	}
	for index, record := range batch.Records {
		trimmed := strings.TrimSpace(string(record))
		if trimmed == "" {
			result.recordError(index, CodeInvalidRecord, "record", "raw record is empty")
			continue
		}
		var decoded map[string]any
		if err := json.Unmarshal(record, &decoded); err != nil {
			result.recordError(index, CodeInvalidRecord, "record", "raw record is not a JSON object")
		}
	}
	return result
}

// IsTransientSQLError classifies database errors that are worth retrying.
func IsTransientSQLError(err error) bool {
	if err == nil {
		return false
	}
	if isConstraintSQLError(err) {
		return false
	}
	message := strings.ToLower(err.Error())
	for _, needle := range []string{
		"database is locked", "database table is locked", "sqlite_busy",
		"database is busy", "i/o error", "disk i/o error", "connection reset",
		"connection refused", "timeout", "temporarily unavailable",
	} {
		if strings.Contains(message, needle) {
			return true
		}
	}
	return false
}

func isConstraintSQLError(err error) bool {
	if err == nil {
		return false
	}
	message := strings.ToLower(err.Error())
	for _, needle := range []string{
		"constraint failed", "unique constraint", "foreign key constraint",
		"not null constraint", "check constraint", "constraint violation",
	} {
		if strings.Contains(message, needle) {
			return true
		}
	}
	return false
}
