import {
  SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
  SocialCaptureBatchSchema,
  SocialCaptureRecordSchema,
  type SocialCaptureBatch,
  type SocialCaptureRecord,
  type SocialPlatform,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

/** Storage adapter key for one pending capture, stable across platforms. */
export function socialCaptureKey(
  record: Pick<SocialCaptureRecord, 'platform' | 'externalId'>,
): string {
  return `${record.platform}:${record.externalId}`;
}

/** Thrown when a record does not satisfy `SocialCaptureRecordSchema`. */
export class SocialCaptureValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid social capture record: ${issues[0] ?? 'unknown validation error'}`);
    this.name = 'SocialCaptureValidationError';
    this.issues = issues;
  }
}

export interface SocialCaptureEnqueueResult {
  /** False when an equivalent pending record already exists. */
  accepted: boolean;
  /** True when `platform + externalId` is already pending. */
  duplicate: boolean;
  captureId: string;
  platform: SocialPlatform;
  externalId: string;
}

/**
 * Persistence boundary for the pending capture queue.
 *
 * The v1 queue ships with `InMemorySocialCaptureStore`; an IndexedDB-backed
 * implementation can replace it without touching queue semantics. The store
 * owns record identity: `insert` must skip keys it already holds and report
 * which records it actually added.
 */
export interface SocialCaptureStore {
  /** Pending records in enqueue order. */
  list(): Promise<SocialCaptureRecord[]>;
  /** Adds records, returning the capture keys that were not already present. */
  insert(records: readonly SocialCaptureRecord[]): Promise<string[]>;
  /** Removes records by capture key; returns how many were actually removed. */
  remove(keys: readonly string[]): Promise<number>;
}

/** In-memory store used by the extension until IndexedDB persistence lands. */
export class InMemorySocialCaptureStore implements SocialCaptureStore {
  private readonly pending = new Map<string, SocialCaptureRecord>();

  async list(): Promise<SocialCaptureRecord[]> {
    return [...this.pending.values()];
  }

  async insert(records: readonly SocialCaptureRecord[]): Promise<string[]> {
    const inserted: string[] = [];
    for (const record of records) {
      const key = socialCaptureKey(record);
      if (this.pending.has(key)) {
        continue;
      }
      this.pending.set(key, record);
      inserted.push(key);
    }
    return inserted;
  }

  async remove(keys: readonly string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      if (this.pending.delete(key)) {
        removed += 1;
      }
    }
    return removed;
  }
}

export interface SocialCaptureQueueOptions {
  store?: SocialCaptureStore;
  now?: () => string;
  createBatchId?: () => string;
}

interface PendingBatch {
  batchId: string;
  keys: string[];
  capturedAt: string;
}

function normalizeBatchLimit(max: number): number {
  if (!Number.isInteger(max) || max <= 0) {
    throw new RangeError(`drainBatch max must be a positive integer, received ${String(max)}`);
  }
  return Math.min(max, SOCIAL_CAPTURE_BATCH_MAX_RECORDS);
}

function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/**
 * Client-side queue for source-level `SocialCaptureRecord` payloads.
 *
 * - Records are validated on enqueue and deduped by `platform + externalId`
 *   while pending; an acknowledged record may be captured again later.
 * - Draining never removes records: only `ack(batchId)` does, so a failed send
 *   can be retried. Re-draining the same pending prefix returns the same
 *   `batchId`, letting the desktop dedupe a retried batch.
 * - A batch is only produced when at least one record is pending, because
 *   `SocialCaptureBatchSchema` requires `records` to be non-empty.
 */
export class SocialCaptureQueue {
  private readonly store: SocialCaptureStore;
  private readonly now: () => string;
  private readonly createBatchId: () => string;
  private readonly batches = new Map<string, PendingBatch>();

  constructor(options: SocialCaptureQueueOptions = {}) {
    this.store = options.store ?? new InMemorySocialCaptureStore();
    this.now = options.now ?? (() => new Date().toISOString());
    this.createBatchId = options.createBatchId ?? (() => `social-batch:${newId()}`);
  }

  /**
   * Validates and enqueues one record.
   *
   * @throws {SocialCaptureValidationError} when the record fails the contract.
   */
  async enqueue(record: unknown): Promise<SocialCaptureEnqueueResult> {
    const parsed = SocialCaptureRecordSchema.safeParse(record);
    if (!parsed.success) {
      throw new SocialCaptureValidationError(
        parsed.error.issues.map((issue) => {
          const path = issue.path.join('.');
          return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
        }),
      );
    }

    const accepted = parsed.data;
    const inserted = await this.store.insert([accepted]);
    const duplicate = inserted.length === 0;

    return {
      accepted: !duplicate,
      duplicate,
      captureId: accepted.captureId,
      platform: accepted.platform,
      externalId: accepted.externalId,
    };
  }

  /**
   * Returns up to `max` pending records (capped at 100) as a valid batch, or
   * `undefined` when nothing is pending. Records stay queued until `ack`.
   */
  async drainBatch(
    max: number = SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
  ): Promise<SocialCaptureBatch | undefined> {
    const limit = normalizeBatchLimit(max);
    const pending = await this.store.list();
    if (pending.length === 0) {
      return undefined;
    }

    const records = pending.slice(0, limit);
    const keys = records.map(socialCaptureKey);
    const existing = this.findBatch(keys);
    const capturedAt = existing?.capturedAt ?? this.now();
    let batchId = existing?.batchId;

    if (batchId === undefined) {
      batchId = this.createBatchId();
      this.batches.set(batchId, { batchId, keys, capturedAt });
    }

    return SocialCaptureBatchSchema.parse({
      batchId,
      records,
      done: records.length === pending.length,
      warnings: [],
      capturedAt,
    });
  }

  /**
   * Acknowledges one drained batch by removing exactly the records it carried.
   * Unknown batch ids are ignored so a replayed ack is harmless.
   *
   * @returns the number of pending records actually removed.
   */
  async ack(batchId: string): Promise<number> {
    const batch = this.batches.get(batchId);
    if (batch === undefined) {
      return 0;
    }

    this.batches.delete(batchId);
    return this.store.remove(batch.keys);
  }

  async pendingCount(): Promise<number> {
    return (await this.store.list()).length;
  }

  private findBatch(keys: readonly string[]): PendingBatch | undefined {
    for (const batch of this.batches.values()) {
      if (sameKeys(batch.keys, keys)) {
        return batch;
      }
    }
    return undefined;
  }
}
