import { newId } from '@product-scout/shared';
import {
  SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
  SocialCaptureAckSchema,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureStatusSchema,
  SocialCaptureTaskSchema,
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureStatus,
  type SocialCaptureTask,
  type SocialObservationSource,
  type SocialSignalSubjectType,
} from '@product-scout/contracts';

/** Runtime message types between the background runner and the content script. */
export const SOCIAL_CAPTURE_ARM_MESSAGE = 'social.capture.arm';
export const SOCIAL_CAPTURE_STOP_MESSAGE = 'social.capture.stop';
export const SOCIAL_CAPTURE_READY_MESSAGE = 'social.capture.ready';

/** Capture depth accepted by an arm message. */
export type SocialCaptureDepth = 'posts' | 'posts_metrics' | 'posts_metrics_comments';

/** Subject a capture run is anchored to. */
export interface SocialCaptureSubject {
  type: SocialSignalSubjectType;
  id: string;
}

/** A hook message that passed every isolated-world check. */
export interface SocialHookObservation {
  /** Allowlisted response URL; HTTPS and parseable. */
  url: URL;
  /** HTTP status reported by the page hook. */
  status: number;
  /** Response content type reported by the page hook. */
  contentType: string;
  /** Parsed JSON body, still untrusted by the adapter. */
  body: unknown;
  /** Capture timestamp, ISO-8601 with an explicit offset or `Z`. */
  capturedAt: string;
  /** Network response (default), embedded page JSON, or a DOM snapshot. */
  source: SocialObservationSource;
}

/** Cancel envelopes carry only the task id they stop. */
const SocialCaptureCancelPayloadSchema = SocialCaptureTaskSchema.pick({ taskId: true });

/** Thrown when a social wire payload fails its contract before sending. */
export class SocialWireValidationError extends Error {
  readonly type: string;
  readonly issues: readonly string[];

  constructor(type: string, issues: readonly string[]) {
    super(`Invalid social wire payload for ${type}: ${issues[0] ?? 'unknown validation error'}`);
    this.name = 'SocialWireValidationError';
    this.type = type;
    this.issues = issues;
  }
}

interface WireIssue {
  path: readonly PropertyKey[];
  message: string;
}

function issueMessages(issues: readonly WireIssue[]): string[] {
  return issues.map((issue) => {
    const path = issue.path.join('.');
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  });
}

/**
 * Builds one extension → desktop envelope.
 *
 * `correlationId` is the task id for task-scoped traffic, the session id for
 * session batches and the batch id for acknowledgements.
 */
function buildEnvelope<T>(type: string, payload: T, correlationId: string): MessageEnvelope<T> {
  return {
    id: newId(),
    version: '1',
    type,
    timestamp: new Date().toISOString(),
    source: 'extension',
    target: 'desktop',
    correlationId,
    payload,
  };
}

/** Builds a `social.capture.task` envelope after validating the task. */
export function socialTaskEnvelope(task: SocialCaptureTask): MessageEnvelope<SocialCaptureTask> {
  const parsed = SocialCaptureTaskSchema.safeParse(task);
  if (!parsed.success) {
    throw new SocialWireValidationError(
      SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
      issueMessages(parsed.error.issues),
    );
  }
  return buildEnvelope(SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE, parsed.data, parsed.data.taskId);
}

/** Builds a `social.capture.cancel` envelope after validating the task id. */
export function socialCancelEnvelope(taskId: string): MessageEnvelope<{ taskId: string }> {
  const parsed = SocialCaptureCancelPayloadSchema.safeParse({ taskId });
  if (!parsed.success) {
    throw new SocialWireValidationError(
      SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
      issueMessages(parsed.error.issues),
    );
  }
  return buildEnvelope(SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE, parsed.data, parsed.data.taskId);
}

/** Builds a `social.capture.status` envelope after validating the status. */
export function socialStatusEnvelope(
  status: SocialCaptureStatus,
): MessageEnvelope<SocialCaptureStatus> {
  const parsed = SocialCaptureStatusSchema.safeParse(status);
  if (!parsed.success) {
    throw new SocialWireValidationError(
      SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
      issueMessages(parsed.error.issues),
    );
  }
  return buildEnvelope(SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE, parsed.data, parsed.data.taskId);
}

/** Builds a `social.capture.ack` envelope after validating the acknowledgement. */
export function socialAckEnvelope(ack: SocialCaptureAck): MessageEnvelope<SocialCaptureAck> {
  const parsed = SocialCaptureAckSchema.safeParse(ack);
  if (!parsed.success) {
    throw new SocialWireValidationError(
      SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
      issueMessages(parsed.error.issues),
    );
  }
  return buildEnvelope(SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE, parsed.data, parsed.data.batchId);
}

/** Builds a `social.capture.batch` envelope after validating the payload. */
export function socialBatchEnvelope(
  payload: SocialCaptureBatchPayload,
): MessageEnvelope<SocialCaptureBatchPayload> {
  const parsed = SocialCaptureBatchPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw new SocialWireValidationError(
      SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
      issueMessages(parsed.error.issues),
    );
  }

  // The schema requires exactly one of taskId/sessionId; fall back to the
  // batch id only so the type checker sees a string.
  const correlationId = parsed.data.taskId ?? parsed.data.sessionId ?? parsed.data.batchId;
  return buildEnvelope(SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE, parsed.data, correlationId);
}
