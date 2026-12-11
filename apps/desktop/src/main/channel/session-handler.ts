import {
  SESSION_COLLECT_ENVELOPE_TYPE,
  SessionCollectPayloadSchema,
  type MessageEnvelope,
  type SessionCollectAckPayload,
  type SessionCollectPayload,
} from '@product-scout/contracts';
import { CollectionServiceError, type SessionIngestOutcome } from '@product-scout/core';

export interface SessionHandlerOptions {
  ingest(payload: SessionCollectPayload): Promise<SessionIngestOutcome>;
  sendAck(payload: SessionCollectAckPayload): void;
  now?: () => number;
  /** Tokens available immediately per session (default 20). */
  burst?: number;
  /** Per-session refill rate in batches per minute (default 180). */
  refillPerMinute?: number;
}

function readSessionId(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const value = (payload as Record<string, unknown>)['sessionId'];
  return typeof value === 'string' && value.startsWith('session:') ? value : undefined;
}

function readBatchIndex(payload: unknown): number {
  if (typeof payload !== 'object' || payload === null) return 0;
  const value = (payload as Record<string, unknown>)['batchIndex'];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

interface TokenBucket {
  tokens: number;
  updatedAt: number;
}

/**
 * Validates and admits one user-assisted capture batch.
 *
 * A done marker with no records is valid; every other empty batch is rejected.
 * The handler is stateful (one instance per container) and admits batches
 * through a per-session token bucket. The defaults (20 burst, 180/min refill)
 * cover the extension's 600 ms debounce (~100 batches/min for one session)
 * with headroom and isolate concurrent sessions from each other.
 */
export function createSessionHandler(options: SessionHandlerOptions) {
  const now = options.now ?? (() => Date.now());
  const burst = options.burst ?? 20;
  const refillPerMinute = options.refillPerMinute ?? 180;
  const refillPerMs = refillPerMinute / 60_000;
  const buckets = new Map<string, TokenBucket>();

  function takeToken(
    sessionId: string,
    timestamp: number,
  ): { ok: true } | { ok: false; retryAfterMs: number } {
    let bucket = buckets.get(sessionId);
    if (bucket === undefined) {
      bucket = { tokens: burst, updatedAt: timestamp };
      buckets.set(sessionId, bucket);
    } else {
      const elapsed = Math.max(0, timestamp - bucket.updatedAt);
      bucket.tokens = Math.min(burst, bucket.tokens + elapsed * refillPerMs);
      bucket.updatedAt = timestamp;
    }

    if (bucket.tokens < 1) {
      const retryAfterMs = refillPerMs > 0 ? Math.ceil((1 - bucket.tokens) / refillPerMs) : 60_000;
      return { ok: false, retryAfterMs };
    }
    bucket.tokens -= 1;
    return { ok: true };
  }

  return {
    async handle(envelope: MessageEnvelope): Promise<void> {
      if (envelope.type !== SESSION_COLLECT_ENVELOPE_TYPE) return;

      const parsed = SessionCollectPayloadSchema.safeParse(envelope.payload);
      if (!parsed.success) {
        const sessionId = readSessionId(envelope.payload);
        if (sessionId !== undefined) {
          options.sendAck({
            sessionId,
            batchIndex: readBatchIndex(envelope.payload),
            status: 'rejected',
            retryable: false,
            errorCode: 'INVALID_DATA',
            message: parsed.error.message.slice(0, 500),
          });
        }
        return;
      }

      const token = takeToken(parsed.data.sessionId, now());
      if (!token.ok) {
        options.sendAck({
          sessionId: parsed.data.sessionId,
          batchIndex: parsed.data.batchIndex,
          status: 'rejected',
          retryable: true,
          errorCode: 'RATE_LIMITED',
          message: `Session batch rate limited; retry after ${token.retryAfterMs} ms`,
        });
        return;
      }

      try {
        await options.ingest(parsed.data);
        options.sendAck({
          sessionId: parsed.data.sessionId,
          batchIndex: parsed.data.batchIndex,
          status: 'accepted',
          retryable: false,
        });
      } catch (error) {
        const serviceError = error instanceof CollectionServiceError ? error : undefined;
        const invalidData = serviceError?.code === 'INVALID_PAYLOAD';
        options.sendAck({
          sessionId: parsed.data.sessionId,
          batchIndex: parsed.data.batchIndex,
          status: 'rejected',
          retryable: serviceError?.retryable ?? true,
          errorCode: invalidData ? 'INVALID_DATA' : 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message.slice(0, 500) : 'Session batch failed',
        });
      }
    },
  };
}
