import { randomUUID } from 'node:crypto';

import {
  SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureRunSummarySchema,
  SocialCaptureSessionRequestSchema,
  SocialCaptureStatusSchema,
  SocialCaptureSubjectSchema,
  type JsonValue,
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureRunSummary,
  type SocialCaptureSessionRequest,
  type SocialCaptureStatus,
  type SocialPlatform,
} from '@product-scout/contracts';
import type {
  SocialCaptureService,
  StartSocialCaptureSessionInput,
  StartSocialCaptureTaskInput,
} from '@product-scout/core';
import type { SocialIngestRunRecord } from '@product-scout/database';
import { AppError } from '@product-scout/shared';

/** How often the idle-session sweep runs unless a caller overrides it. */
export const SOCIAL_CAPTURE_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** Runs whose summaries the sweep re-reads; bounded so the map stays cheap. */
const MAX_TRACKED_RUNS = 100;

const MAX_SUMMARY_WARNINGS = 50;
const MAX_SUMMARY_ERRORS = 50;

/**
 * The slice of `SocialCaptureService` the gateway drives, plus the run reader
 * it needs to emit a summary after the service persists a change.
 *
 * `startTask` returns only ids, and `handleBatch` returns only an ack, so the
 * persisted run must be re-read (design §7.1: the gateway tracks runs and
 * emits progress). The desktop container wires `getRun` to the run repository.
 */
export interface SocialCaptureGatewayCapture extends Pick<
  SocialCaptureService,
  'startTask' | 'handleBatch' | 'handleStatus' | 'cancel' | 'sweepIdleSessions'
> {
  getRun(runId: string): SocialIngestRunRecord | undefined;
}

export interface SocialCaptureGatewayOptions {
  /** Writes one envelope to the connected extension client (usually server.send). */
  send: (envelope: MessageEnvelope) => void;
  capture: SocialCaptureGatewayCapture;
  /** Desktop event bus used for `social.capture.updated`. */
  emit: (channel: 'social.capture.updated', payload: SocialCaptureRunSummary) => void;
  now?: () => Date;
  /** Idle-session sweep interval; 0 disables the timer (tests). */
  sweepIntervalMs?: number;
}

export interface SocialCaptureGateway {
  start(input: StartSocialCaptureTaskInput): Promise<SocialCaptureRunSummary>;
  /**
   * Asks the extension to start a user-assisted session from its own UI.
   *
   * Fire-and-forget: the request only carries the resolved subject and caps;
   * the extension owns host permission and the session id, and the desktop
   * creates no run until the first session batch arrives.
   */
  requestSession(input: StartSocialCaptureSessionInput): Promise<{ requestId: string }>;
  cancel(runId: string): Promise<SocialCaptureRunSummary>;
  handleEnvelope(envelope: MessageEnvelope): Promise<void>;
  dispose(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSocialPlatform(value: unknown): value is SocialPlatform {
  return (
    value === 'tiktok' ||
    value === 'pinterest' ||
    value === 'reddit' ||
    value === 'instagram' ||
    value === 'youtube' ||
    value === 'x'
  );
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
  );
}

function boundedString(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function boundedWarnings(warnings: readonly JsonValue[]): string[] {
  return warnings
    .filter((warning): warning is string => typeof warning === 'string' && warning.length > 0)
    .map((warning) => boundedString(warning, 500))
    .slice(-MAX_SUMMARY_WARNINGS);
}

function boundedErrors(errors: readonly JsonValue[]): { code: string; message: string }[] {
  const parsed: { code: string; message: string }[] = [];
  for (const error of errors) {
    if (!isRecord(error)) {
      continue;
    }
    const code = error['code'];
    const message = error['message'];
    if (typeof code !== 'string' || code.length === 0) {
      continue;
    }
    parsed.push({
      code: boundedString(code, 64),
      // A stored error without a message cannot satisfy the summary contract;
      // surface the code as the message rather than dropping the error.
      message:
        typeof message === 'string' && message.length > 0
          ? boundedString(message, 500)
          : boundedString(code, 500),
    });
  }
  return parsed.slice(-MAX_SUMMARY_ERRORS);
}

/**
 * Maps one persisted run to the renderer summary.
 *
 * Optional fields stay absent when the run has none; a legacy run without a
 * `mode` or a usable platform cannot be represented and is skipped instead of
 * guessing.
 */
export function toSocialCaptureRunSummary(
  run: SocialIngestRunRecord,
): SocialCaptureRunSummary | undefined {
  const platform = run.platforms.find(isSocialPlatform);
  if (run.mode === undefined || platform === undefined) {
    return undefined;
  }

  const subject = SocialCaptureSubjectSchema.safeParse(run.subject);
  const query = typeof run.query === 'string' ? run.query.trim() : undefined;

  const candidate = {
    id: run.id,
    platform,
    mode: run.mode,
    status: run.status,
    ...(query !== undefined && query.length > 0 && query.length <= 200 ? { query } : {}),
    ...(subject.success ? { subject: subject.data } : {}),
    postCount: run.postCount,
    commentCount: run.commentCount,
    errorCount: run.errorCount,
    warnings: boundedWarnings(run.warnings),
    errors: boundedErrors(run.errors),
    ...(isIsoTimestamp(run.startedAt) ? { startedAt: run.startedAt } : {}),
    ...(isIsoTimestamp(run.completedAt) ? { completedAt: run.completedAt } : {}),
    createdAt: run.createdAt,
  };

  const parsed = SocialCaptureRunSummarySchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

function readBatchId(payload: unknown): string | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  const batchId = payload['batchId'];
  return typeof batchId === 'string' && batchId.length > 0 ? batchId : undefined;
}

function readCorrelationRunId(payload: {
  taskId?: string | undefined;
  sessionId?: string | undefined;
}): string | undefined {
  return payload.taskId ?? payload.sessionId;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Desktop side of the extension social capture channel.
 *
 * It validates `social.capture.batch` / `social.capture.status`, delegates
 * run lifecycle to `SocialCaptureService`, acknowledges every accepted or
 * rejected batch once per envelope (the service de-duplicates by `batchId`),
 * and emits `social.capture.updated` after each persisted change. The gateway
 * never writes posts or comments itself.
 */
export function createSocialCaptureGateway(
  options: SocialCaptureGatewayOptions,
): SocialCaptureGateway {
  const now = options.now ?? (() => new Date());
  const sweepIntervalMs = options.sweepIntervalMs ?? SOCIAL_CAPTURE_SWEEP_INTERVAL_MS;

  let disposed = false;
  let timer: NodeJS.Timeout | undefined;
  /** Last emitted summary signature per run, oldest first, bounded. */
  const tracked = new Map<string, string>();

  function remember(summary: SocialCaptureRunSummary): boolean {
    const signature = JSON.stringify(summary);
    if (tracked.get(summary.id) === signature) {
      return false;
    }
    tracked.delete(summary.id);
    tracked.set(summary.id, signature);
    if (tracked.size > MAX_TRACKED_RUNS) {
      const oldest = tracked.keys().next().value;
      if (oldest !== undefined) {
        tracked.delete(oldest);
      }
    }
    return true;
  }

  function sendAck(ack: SocialCaptureAck): void {
    const envelope: MessageEnvelope<SocialCaptureAck> = {
      id: randomUUID(),
      version: '1',
      type: SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
      timestamp: now().toISOString(),
      source: 'desktop',
      target: 'extension',
      correlationId: ack.batchId,
      payload: ack,
    };
    try {
      options.send(envelope);
    } catch {
      // A disconnected extension rejects the envelope; the batch outcome is
      // already persisted and the extension retries the batch on reconnect.
    }
  }

  function readSummary(runId: string): SocialCaptureRunSummary | undefined {
    let run: SocialIngestRunRecord | undefined;
    try {
      run = options.capture.getRun(runId);
    } catch {
      return undefined;
    }
    return run === undefined ? undefined : toSocialCaptureRunSummary(run);
  }

  function emitSummary(summary: SocialCaptureRunSummary): void {
    if (!remember(summary)) {
      return;
    }
    try {
      options.emit('social.capture.updated', summary);
    } catch {
      // Event listeners are isolated by the event bus; never fail a batch.
    }
  }

  function emitRun(runId: string): void {
    const summary = readSummary(runId);
    if (summary !== undefined) {
      emitSummary(summary);
    }
  }

  function sweep(): void {
    let swept = 0;
    try {
      swept = options.capture.sweepIdleSessions();
    } catch {
      return;
    }
    if (swept <= 0) {
      return;
    }
    // Only runs the gateway has already announced are re-read; sweeping never
    // scans post or comment tables. A finalized run's summary differs from the
    // one last emitted, so this is where a partial idle run reaches the UI.
    for (const runId of Array.from(tracked.keys())) {
      if (disposed) {
        return;
      }
      emitRun(runId);
    }
  }

  async function handleBatchEnvelope(payload: unknown): Promise<void> {
    const parsed = SocialCaptureBatchPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      const batchId = readBatchId(payload);
      if (batchId === undefined) {
        return;
      }
      sendAck({
        batchId,
        status: 'rejected',
        retryable: false,
        errorCode: 'INVALID_BATCH',
        message: boundedString(parsed.error.message, 500),
      });
      return;
    }

    const batch = parsed.data;
    let ack: SocialCaptureAck;
    try {
      ack = await options.capture.handleBatch(batch);
    } catch (error) {
      ack = {
        batchId: batch.batchId,
        status: 'rejected',
        retryable: true,
        errorCode: 'INTERNAL_ERROR',
        message: boundedString(errorMessage(error), 500),
      };
    }

    sendAck(ack);
    const runId = readCorrelationRunId(batch);
    if (runId !== undefined) {
      emitRun(runId);
    }
  }

  async function handleStatusEnvelope(payload: unknown): Promise<void> {
    const parsed = SocialCaptureStatusSchema.safeParse(payload);
    if (!parsed.success) {
      return;
    }
    const status: SocialCaptureStatus = parsed.data;
    try {
      options.capture.handleStatus(status);
    } catch {
      return;
    }
    emitRun(status.taskId);
  }

  async function start(input: StartSocialCaptureTaskInput): Promise<SocialCaptureRunSummary> {
    const result = await options.capture.startTask(input);
    const summary = readSummary(result.runId);
    if (summary === undefined) {
      throw new AppError(
        'INTERNAL_ERROR',
        `social capture run could not be read after starting: ${result.runId}`,
      );
    }
    emitSummary(summary);
    return summary;
  }

  async function requestSession(
    input: StartSocialCaptureSessionInput,
  ): Promise<{ requestId: string }> {
    if (disposed) {
      throw new AppError('INTERNAL_ERROR', 'social capture gateway has been disposed');
    }
    const requestId = randomUUID();
    const parsed = SocialCaptureSessionRequestSchema.safeParse({
      requestId,
      platform: input.platform,
      query: input.query,
      subject: input.subject,
      ...(input.caps === undefined ? {} : { caps: input.caps }),
    });
    if (!parsed.success) {
      throw new AppError(
        'INVALID_INPUT',
        `invalid social capture session request: ${parsed.error.message}`,
      );
    }

    const request: SocialCaptureSessionRequest = parsed.data;
    const envelope: MessageEnvelope<SocialCaptureSessionRequest> = {
      id: randomUUID(),
      version: '1',
      type: SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE,
      timestamp: now().toISOString(),
      source: 'desktop',
      target: 'extension',
      correlationId: request.requestId,
      payload: request,
    };
    // One envelope only. The extension turns it into a user gesture prompt;
    // a disconnected channel throws here so the renderer can report it.
    options.send(envelope);
    return { requestId: request.requestId };
  }

  async function cancel(runId: string): Promise<SocialCaptureRunSummary> {
    const run = await options.capture.cancel(runId);
    const summary = toSocialCaptureRunSummary(run);
    if (summary === undefined) {
      throw new AppError('INTERNAL_ERROR', `social capture run is not renderable: ${runId}`);
    }
    emitSummary(summary);
    return summary;
  }

  if (sweepIntervalMs > 0) {
    timer = setInterval(sweep, sweepIntervalMs);
    timer.unref?.();
  }

  return {
    start,
    requestSession,
    cancel,
    async handleEnvelope(envelope: MessageEnvelope): Promise<void> {
      if (disposed) {
        return;
      }
      // Only extension → desktop traffic belongs to this gateway; a forged or
      // misrouted envelope is ignored, never thrown back at the server.
      if (envelope.source !== 'extension' || envelope.target !== 'desktop') {
        return;
      }
      if (envelope.type === SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE) {
        await handleBatchEnvelope(envelope.payload);
        return;
      }
      if (envelope.type === SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE) {
        await handleStatusEnvelope(envelope.payload);
      }
    },
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      tracked.clear();
    },
  };
}
