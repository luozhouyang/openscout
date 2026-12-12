import {
  SOCIAL_CAPTURE_BATCH_MAX_COMMENTS,
  SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type SocialCaptureBatchPayload,
  type SocialCaptureComment,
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

/** Storage adapter key for one pending comment, stable across platforms. */
export function socialCommentKey(
  comment: Pick<SocialCaptureComment, 'platform' | 'externalId'>,
): string {
  return `${comment.platform}:${comment.externalId}`;
}

/** Thrown when a value does not satisfy its capture contract. */
export class SocialCaptureValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[], kind: 'record' | 'comment' | 'batch' = 'record') {
    super(`Invalid social capture ${kind}: ${issues[0] ?? 'unknown validation error'}`);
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

export interface SocialCaptureCommentEnqueueResult {
  /** False when an equivalent pending comment already exists. */
  accepted: boolean;
  /** True when `platform + externalId` is already pending. */
  duplicate: boolean;
}

/**
 * Persistence boundary for the pending capture queue.
 *
 * The v1 queue ships with `InMemorySocialCaptureStore`; an IndexedDB-backed
 * implementation can replace it without touching queue semantics. The store
 * owns identity: `insert`/`insertComments` must skip keys they already hold
 * and report which items they actually added. Records and comments live in
 * separate namespaces even when their `platform + externalId` keys collide.
 */
export interface SocialCaptureStore {
  /** Pending records in enqueue order. */
  list(): Promise<SocialCaptureRecord[]>;
  /** Pending comments in enqueue order. */
  listComments(): Promise<SocialCaptureComment[]>;
  /** Adds records, returning the capture keys that were not already present. */
  insert(records: readonly SocialCaptureRecord[]): Promise<string[]>;
  /** Adds comments, returning the capture keys that were not already present. */
  insertComments(comments: readonly SocialCaptureComment[]): Promise<string[]>;
  /** Removes records by capture key; returns how many were actually removed. */
  remove(keys: readonly string[]): Promise<number>;
  /** Removes comments by capture key; returns how many were actually removed. */
  removeComments(keys: readonly string[]): Promise<number>;
}

/** In-memory store used by the extension until IndexedDB persistence lands. */
export class InMemorySocialCaptureStore implements SocialCaptureStore {
  private readonly pendingRecords = new Map<string, SocialCaptureRecord>();
  private readonly pendingComments = new Map<string, SocialCaptureComment>();

  async list(): Promise<SocialCaptureRecord[]> {
    return [...this.pendingRecords.values()];
  }

  async listComments(): Promise<SocialCaptureComment[]> {
    return [...this.pendingComments.values()];
  }

  async insert(records: readonly SocialCaptureRecord[]): Promise<string[]> {
    const inserted: string[] = [];
    for (const record of records) {
      const key = socialCaptureKey(record);
      if (this.pendingRecords.has(key)) {
        continue;
      }
      this.pendingRecords.set(key, record);
      inserted.push(key);
    }
    return inserted;
  }

  async insertComments(comments: readonly SocialCaptureComment[]): Promise<string[]> {
    const inserted: string[] = [];
    for (const comment of comments) {
      const key = socialCommentKey(comment);
      if (this.pendingComments.has(key)) {
        continue;
      }
      this.pendingComments.set(key, comment);
      inserted.push(key);
    }
    return inserted;
  }

  async remove(keys: readonly string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      if (this.pendingRecords.delete(key)) {
        removed += 1;
      }
    }
    return removed;
  }

  async removeComments(keys: readonly string[]): Promise<number> {
    let removed = 0;
    for (const key of keys) {
      if (this.pendingComments.delete(key)) {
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

/**
 * Identifies the capture task or session a drain belongs to.
 *
 * Exactly one of `taskId` / `sessionId` is required, matching
 * `SocialCaptureBatchPayloadSchema`.
 */
export interface SocialCaptureDrainInput {
  mode: 'task' | 'session';
  taskId?: string;
  sessionId?: string;
}

interface DrainCorrelation {
  mode: 'task' | 'session';
  correlationKey: string;
  taskId?: string;
  sessionId?: string;
}

interface PendingBatch {
  batchId: string;
  batchIndex: number;
  correlationKey: string;
  platform: SocialPlatform;
  recordKeys: string[];
  commentKeys: string[];
  capturedAt: string;
}

function validateDrainInput(input: SocialCaptureDrainInput): DrainCorrelation {
  if (input.mode !== 'task' && input.mode !== 'session') {
    throw new RangeError(
      `drainPayload mode must be 'task' or 'session', received ${String(input.mode)}`,
    );
  }

  if (input.mode === 'task') {
    if (typeof input.taskId !== 'string' || input.taskId.length === 0) {
      throw new RangeError('drainPayload with mode task requires a taskId');
    }
    if (input.sessionId !== undefined) {
      throw new RangeError('drainPayload with mode task must not include a sessionId');
    }
    return { mode: 'task', taskId: input.taskId, correlationKey: `task:${input.taskId}` };
  }

  if (typeof input.sessionId !== 'string' || input.sessionId.length === 0) {
    throw new RangeError('drainPayload with mode session requires a sessionId');
  }
  if (input.taskId !== undefined) {
    throw new RangeError('drainPayload with mode session must not include a taskId');
  }
  return {
    mode: 'session',
    sessionId: input.sessionId,
    correlationKey: `session:${input.sessionId}`,
  };
}

function validationIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string[] {
  return issues.map((issue) => {
    const path = issue.path.join('.');
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  });
}

function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

/**
 * Client-side queue for `SocialCaptureRecord` and `SocialCaptureComment`
 * payloads.
 *
 * - Records and comments are validated on enqueue and deduped by
 *   `platform + externalId` while pending; an acknowledged item may be
 *   captured again later.
 * - `drainPayload` drains the platform of the oldest pending item so every
 *   batch carries a single platform, as the wire schema requires.
 * - Draining never removes items: only `ack(batchId)` does, so a failed send
 *   can be retried. Re-draining the same pending prefix returns the same
 *   `batchId`, index and capture timestamp, letting the desktop dedupe a
 *   retried batch.
 * - `done` is true only when no record and no comment remains pending for any
 *   platform, including items beyond the batch caps.
 */
export class SocialCaptureQueue {
  private readonly store: SocialCaptureStore;
  private readonly now: () => string;
  private readonly createBatchId: () => string;
  private readonly batches = new Map<string, PendingBatch>();
  private readonly nextBatchIndexes = new Map<string, number>();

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
      throw new SocialCaptureValidationError(validationIssues(parsed.error.issues));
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
   * Validates and enqueues one comment.
   *
   * @throws {SocialCaptureValidationError} when the comment fails the contract.
   */
  async enqueueComment(comment: unknown): Promise<SocialCaptureCommentEnqueueResult> {
    const parsed = SocialCaptureCommentSchema.safeParse(comment);
    if (!parsed.success) {
      throw new SocialCaptureValidationError(validationIssues(parsed.error.issues), 'comment');
    }

    const inserted = await this.store.insertComments([parsed.data]);

    return { accepted: inserted.length > 0, duplicate: inserted.length === 0 };
  }

  /**
   * Returns the next pending batch for one task or session, or `undefined`
   * when neither queue holds anything.
   *
   * @throws {RangeError} when the mode/id combination is invalid.
   * @throws {SocialCaptureValidationError} when the assembled payload fails
   *   the wire contract (defensive; enqueue already validated each item).
   */
  async drainPayload(
    input: SocialCaptureDrainInput,
  ): Promise<SocialCaptureBatchPayload | undefined> {
    const correlation = validateDrainInput(input);
    const [pendingRecords, pendingComments] = await Promise.all([
      this.store.list(),
      this.store.listComments(),
    ]);
    if (pendingRecords.length === 0 && pendingComments.length === 0) {
      return undefined;
    }

    const oldest = pendingRecords[0] ?? pendingComments[0];
    if (oldest === undefined) {
      return undefined;
    }
    const platform = oldest.platform;
    const records = pendingRecords
      .filter((record) => record.platform === platform)
      .slice(0, SOCIAL_CAPTURE_BATCH_MAX_RECORDS);
    const comments = pendingComments
      .filter((comment) => comment.platform === platform)
      .slice(0, SOCIAL_CAPTURE_BATCH_MAX_COMMENTS);
    const recordKeys = records.map(socialCaptureKey);
    const commentKeys = comments.map(socialCommentKey);

    let batch = this.findBatch(correlation.correlationKey, platform, recordKeys, commentKeys);
    if (batch === undefined) {
      const batchIndex = this.nextBatchIndexes.get(correlation.correlationKey) ?? 0;
      this.nextBatchIndexes.set(correlation.correlationKey, batchIndex + 1);
      batch = {
        batchId: this.createBatchId(),
        batchIndex,
        correlationKey: correlation.correlationKey,
        platform,
        recordKeys,
        commentKeys,
        capturedAt: this.now(),
      };
      this.batches.set(batch.batchId, batch);
    }

    const done =
      records.length === pendingRecords.length && comments.length === pendingComments.length;
    const target =
      correlation.mode === 'task'
        ? { taskId: correlation.taskId }
        : { sessionId: correlation.sessionId };

    const candidate = {
      batchId: batch.batchId,
      ...target,
      platform,
      mode: correlation.mode,
      batchIndex: batch.batchIndex,
      records,
      comments,
      done,
      warnings: [],
      capturedAt: batch.capturedAt,
    };

    const parsed = SocialCaptureBatchPayloadSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new SocialCaptureValidationError(validationIssues(parsed.error.issues), 'batch');
    }
    return parsed.data;
  }

  /**
   * Acknowledges one drained batch by removing exactly the records and
   * comments it carried. Unknown batch ids are ignored so a replayed ack is
   * harmless.
   *
   * @returns the number of pending items actually removed.
   */
  async ack(batchId: string): Promise<number> {
    const batch = this.batches.get(batchId);
    if (batch === undefined) {
      return 0;
    }

    this.batches.delete(batchId);
    const [recordsRemoved, commentsRemoved] = await Promise.all([
      this.store.remove(batch.recordKeys),
      this.store.removeComments(batch.commentKeys),
    ]);
    return recordsRemoved + commentsRemoved;
  }

  /** Total number of pending records and comments. */
  async pendingCount(): Promise<number> {
    const [records, comments] = await Promise.all([this.store.list(), this.store.listComments()]);
    return records.length + comments.length;
  }

  /** Number of pending comments. */
  async pendingCommentCount(): Promise<number> {
    return (await this.store.listComments()).length;
  }

  private findBatch(
    correlationKey: string,
    platform: SocialPlatform,
    recordKeys: readonly string[],
    commentKeys: readonly string[],
  ): PendingBatch | undefined {
    for (const batch of this.batches.values()) {
      if (
        batch.correlationKey === correlationKey &&
        batch.platform === platform &&
        sameKeys(batch.recordKeys, recordKeys) &&
        sameKeys(batch.commentKeys, commentKeys)
      ) {
        return batch;
      }
    }
    return undefined;
  }
}
