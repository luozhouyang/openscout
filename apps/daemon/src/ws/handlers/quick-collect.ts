import {
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
  QuickCaptureRequestSchema,
  QuickCollectPayloadSchema,
  parseMarketplaceListing,
  validateQuickCollectConsistency,
  type MessageEnvelope,
  type QuickCaptureRequest,
  type QuickCollectAckPayload,
  type QuickCollectPayload,
} from '@openscout/contracts';
import type { QuickCollectOutcome } from '@openscout/core';

export interface QuickHandlerOptions {
  ingest(payload: QuickCollectPayload): Promise<QuickCollectOutcome>;
  schedule(request: QuickCaptureRequest): Promise<QuickCollectOutcome>;
  sendAck(payload: QuickCollectAckPayload): void;
  now?: () => number;
  limit?: number;
  windowMs?: number;
}

/**
 * Validates and admits one Quick Add delivery.
 *
 * Both the lightweight desktop-scheduled request (collect.quick.request) and
 * the legacy pre-extracted payload (collect.quick) share one sliding quota
 * window, so neither route can be used to bypass the per-process limit. Build
 * the handler once per container so the window survives across envelopes.
 */
export function createQuickHandler(options: QuickHandlerOptions) {
  const now = options.now ?? (() => Date.now());
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const arrivals: number[] = [];

  function readQuickId(payload: unknown): string | undefined {
    if (typeof payload !== 'object' || payload === null) return undefined;
    const value = (payload as Record<string, unknown>)['quickId'];
    return typeof value === 'string' && value.startsWith('quick:') ? value : undefined;
  }

  function admit(quickId: string): boolean {
    const timestamp = now();
    while (arrivals.length > 0 && arrivals[0]! <= timestamp - windowMs) {
      arrivals.shift();
    }
    if (arrivals.length >= limit) {
      options.sendAck({
        quickId,
        status: 'rejected',
        retryable: true,
        errorCode: 'RATE_LIMITED',
        message: 'Too many quick add requests',
      });
      return false;
    }
    arrivals.push(timestamp);
    return true;
  }

  async function settle(quickId: string, run: () => Promise<QuickCollectOutcome>): Promise<void> {
    try {
      const outcome = await run();
      if (outcome.status === 'rejected') {
        options.sendAck({
          quickId,
          status: 'rejected',
          retryable: false,
          errorCode: 'INVALID_DATA',
          message: outcome.message,
        });
        return;
      }
      // already_completed is a successful replay: the rows already exist.
      options.sendAck({ quickId, status: 'accepted', retryable: false });
    } catch (error) {
      options.sendAck({
        quickId,
        status: 'rejected',
        retryable: true,
        errorCode: 'INTERNAL_ERROR',
        message: error instanceof Error ? error.message.slice(0, 500) : 'Quick add failed',
      });
    }
  }

  async function handleLegacy(payload: unknown): Promise<void> {
    const parsed = QuickCollectPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      const quickId = readQuickId(payload);
      if (quickId !== undefined) {
        options.sendAck({
          quickId,
          status: 'rejected',
          retryable: false,
          errorCode: 'INVALID_DATA',
          message: parsed.error.message.slice(0, 500),
        });
      }
      return;
    }

    const consistency = validateQuickCollectConsistency(parsed.data);
    if (!consistency.ok) {
      options.sendAck({
        quickId: parsed.data.quickId,
        status: 'rejected',
        retryable: false,
        errorCode: 'INVALID_DATA',
        message: consistency.message,
      });
      return;
    }

    if (!admit(parsed.data.quickId)) {
      return;
    }
    await settle(parsed.data.quickId, () => options.ingest(parsed.data));
  }

  async function handleRequest(payload: unknown): Promise<void> {
    const parsed = QuickCaptureRequestSchema.safeParse(payload);
    if (!parsed.success) {
      const quickId = readQuickId(payload);
      if (quickId !== undefined) {
        options.sendAck({
          quickId,
          status: 'rejected',
          retryable: false,
          errorCode: 'INVALID_DATA',
          message: parsed.error.message.slice(0, 500),
        });
      }
      return;
    }

    const target = parseMarketplaceListing(parsed.data.url);
    if (target === undefined || target.platform !== parsed.data.platform) {
      options.sendAck({
        quickId: parsed.data.quickId,
        status: 'rejected',
        retryable: false,
        errorCode: 'INVALID_DATA',
        message: 'platform does not match the target URL',
      });
      return;
    }

    if (!admit(parsed.data.quickId)) {
      return;
    }
    await settle(parsed.data.quickId, () => options.schedule(parsed.data));
  }

  return {
    handleLegacy,
    handleRequest,
    async handle(envelope: MessageEnvelope): Promise<void> {
      if (envelope.type === QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE) {
        await handleRequest(envelope.payload);
        return;
      }
      if (envelope.type === QUICK_COLLECT_ENVELOPE_TYPE) {
        await handleLegacy(envelope.payload);
      }
    },
  };
}
