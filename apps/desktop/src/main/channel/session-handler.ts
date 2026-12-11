import {
  SESSION_COLLECT_ENVELOPE_TYPE,
  SessionCollectPayloadSchema,
  type MessageEnvelope,
  type SessionCollectAckPayload,
  type SessionCollectPayload,
} from '@product-scout/contracts';
import type { SessionIngestOutcome } from '@product-scout/core';

export interface SessionHandlerOptions {
  ingest(payload: SessionCollectPayload): Promise<SessionIngestOutcome>;
  sendAck(payload: SessionCollectAckPayload): void;
  now?: () => number;
  limit?: number;
  windowMs?: number;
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

/**
 * Validates and admits one user-assisted capture batch.
 *
 * A done marker with no records is valid; every other empty batch is rejected.
 * The handler is stateful (one instance per container) so the sliding window
 * spans every session batch in the process. The limit is intentionally
 * generous: the extension sends one message per debounced scroll batch, not
 * per record.
 */
export function createSessionHandler(options: SessionHandlerOptions) {
  const now = options.now ?? (() => Date.now());
  const limit = options.limit ?? 120;
  const windowMs = options.windowMs ?? 60_000;
  const arrivals: number[] = [];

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

      const timestamp = now();
      while (arrivals.length > 0 && arrivals[0]! <= timestamp - windowMs) {
        arrivals.shift();
      }
      if (arrivals.length >= limit) {
        options.sendAck({
          sessionId: parsed.data.sessionId,
          batchIndex: parsed.data.batchIndex,
          status: 'rejected',
          retryable: true,
          errorCode: 'RATE_LIMITED',
          message: 'Too many session batches',
        });
        return;
      }
      arrivals.push(timestamp);

      try {
        await options.ingest(parsed.data);
        options.sendAck({
          sessionId: parsed.data.sessionId,
          batchIndex: parsed.data.batchIndex,
          status: 'accepted',
          retryable: false,
        });
      } catch (error) {
        options.sendAck({
          sessionId: parsed.data.sessionId,
          batchIndex: parsed.data.batchIndex,
          status: 'rejected',
          retryable: true,
          errorCode: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message.slice(0, 500) : 'Session batch failed',
        });
      }
    },
  };
}
