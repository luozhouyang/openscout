import { z } from 'zod';

/**
 * Stable machine-readable error codes for the task/execution/result protocol.
 *
 * Messages are diagnostic only; callers must branch on these codes.
 */
export const TASK_ERROR_CODES = [
  'TASK_NOT_FOUND',
  'TASK_INVALID_STATE',
  'TASK_CANNOT_CANCEL',
  'TASK_CANNOT_RESUME',
  'TASK_RETRY_EXHAUSTED',
] as const;

export const ATTEMPT_ERROR_CODES = [
  'ATTEMPT_NOT_FOUND',
  'ATTEMPT_INVALID_STATE',
  'ATTEMPT_ALREADY_RUNNING',
] as const;

export const EXECUTION_ERROR_CODES = [
  'EXECUTION_NOT_FOUND',
  'EXECUTION_INVALID_STATE',
  'EXECUTION_DISPATCH_FAILED',
  'EXECUTION_HEARTBEAT_TIMEOUT',
  'EXECUTION_TAB_CLOSED',
  'EXECUTION_RUNTIME_LOST',
  'EXECUTION_CHECKPOINT_CONFLICT',
] as const;

export const PROTOCOL_ERROR_CODES = [
  'PROTOCOL_VERSION_UNSUPPORTED',
  'PROTOCOL_INVALID_MESSAGE',
  'PROTOCOL_INVALID_RELATION',
  'PROTOCOL_DUPLICATE_MESSAGE',
  'PROTOCOL_FEATURE_NOT_NEGOTIATED',
  'PROTOCOL_COMMAND_ID_CONFLICT',
  'COMMAND_EXPIRED',
  'COMMAND_ACK_TIMEOUT',
] as const;

export const RESULT_ERROR_CODES = [
  'RESULT_BATCH_INVALID',
  'RESULT_BATCH_DUPLICATE',
  'RESULT_BATCH_IDEMPOTENCY_CONFLICT',
  'RESULT_BATCH_TOO_LARGE',
  'RESULT_BATCH_PERSIST_FAILED',
  'RESULT_BATCH_ACK_FAILED',
] as const;

export const INGESTION_ERROR_CODES = [
  'INGESTION_SCHEMA_INVALID',
  'INGESTION_RECORD_INVALID',
  'INGESTION_NORMALIZATION_FAILED',
  'INGESTION_DEDUP_FAILED',
  'INGESTION_DOMAIN_WRITE_FAILED',
  'INGESTION_OBSERVATION_WRITE_FAILED',
  'INGESTION_EVIDENCE_WRITE_FAILED',
  'INGESTION_LEASE_LOST',
  'INGESTION_RETRY_EXHAUSTED',
  'INGESTION_DEAD_LETTER',
  'INGESTION_ENQUEUE_FAILED',
] as const;

export const TaskErrorCodeSchema = z.enum(TASK_ERROR_CODES);
export const AttemptErrorCodeSchema = z.enum(ATTEMPT_ERROR_CODES);
export const ExecutionErrorCodeSchema = z.enum(EXECUTION_ERROR_CODES);
export const ProtocolErrorCodeSchema = z.enum(PROTOCOL_ERROR_CODES);
export const ResultErrorCodeSchema = z.enum(RESULT_ERROR_CODES);
export const IngestionErrorCodeSchema = z.enum(INGESTION_ERROR_CODES);

export type TaskErrorCode = z.infer<typeof TaskErrorCodeSchema>;
export type AttemptErrorCode = z.infer<typeof AttemptErrorCodeSchema>;
export type ExecutionErrorCode = z.infer<typeof ExecutionErrorCodeSchema>;
export type ProtocolErrorCode = z.infer<typeof ProtocolErrorCodeSchema>;
export type ResultErrorCode = z.infer<typeof ResultErrorCodeSchema>;
export type IngestionErrorCode = z.infer<typeof IngestionErrorCodeSchema>;
