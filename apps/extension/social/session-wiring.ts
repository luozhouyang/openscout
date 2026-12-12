import {
  SocialCaptureAckSchema,
  SocialCaptureBatchPayloadSchema,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialCaptureSubject,
  type SocialPlatform,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import { CONTENT_PING_MESSAGE } from '../task-engine/tab-manager.ts';
import {
  parseSocialCaptureArm,
  type SocialCaptureArmState,
  type SocialCaptureDepth,
} from './bridge.ts';

/**
 * Content-script wiring shared by the isolated-world entrypoint and its tests.
 *
 * Three responsibilities live here:
 * - parse an arm request without losing the caps the background runner sent;
 * - answer the TabManager ready ping;
 * - stream the local capture queue to the background one batch at a time,
 *   releasing entries only when the desktop acknowledges their batchId.
 */

/** Content → background message carrying one capture batch. */
export const SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE = 'social.capture.batch';
/** Background → content acknowledgement for one batch (task or session). */
export const SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE = 'social.capture.ack';

/** Hard cap on a user-assisted session's scroll steps (design §5.3). */
export const SOCIAL_SESSION_MAX_SCROLL_STEPS = 20;

/**
 * Session scroll steps: the requested `maxPages` may only lower the hard cap.
 * A missing/invalid value keeps the 20-step session default.
 */
export function resolveSessionScrollSteps(maxPages: number | undefined): number {
  if (maxPages === undefined || !Number.isFinite(maxPages)) {
    return SOCIAL_SESSION_MAX_SCROLL_STEPS;
  }
  return Math.max(1, Math.min(SOCIAL_SESSION_MAX_SCROLL_STEPS, Math.floor(maxPages)));
}

/** Caps accepted by an arm message; defaults and maxima follow design §5.3/§5.4. */
export interface SocialArmCaps {
  maxItems: number;
  maxPages: number;
  maxDetailPosts: number;
  maxCommentsPerPost: number;
  maxComments: number;
}

export const DEFAULT_SOCIAL_ARM_CAPS: Readonly<SocialArmCaps> = Object.freeze({
  maxItems: 100,
  maxPages: 5,
  maxDetailPosts: 10,
  maxCommentsPerPost: 100,
  maxComments: 500,
});

const MAX_SOCIAL_ARM_CAPS: Readonly<SocialArmCaps> = Object.freeze({
  maxItems: 100,
  // Task search phases use at most 5 pages (contract §4.2); a user-assisted
  // session may ask for up to 20 scroll steps (§5.3). Accept the larger
  // session value here so the arm message is not silently clamped.
  maxPages: 20,
  maxDetailPosts: 30,
  maxCommentsPerPost: 100,
  maxComments: 500,
});

/** Parsed arm request, including everything a capture phase needs. */
export interface SocialArmConfig extends SocialCaptureArmState {
  mode: 'task' | 'session';
  depth: SocialCaptureDepth;
  caps: SocialArmCaps;
  query?: string;
  /** Which phase the runner armed; omitted when the page kind decides. */
  phase?: 'search' | 'detail';
  /** Keys captured by earlier task phases, used for cross-page dedupe. */
  seenPostIds?: string[];
  seenCommentIds?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedInteger(value: unknown, minimum: number, maximum: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return undefined;
  }
  if (value < minimum || value > maximum) {
    return undefined;
  }
  return value;
}

function boundedNonNegativeInteger(value: unknown, maximum: number): number | undefined {
  return boundedInteger(value, 0, maximum);
}

function readCaps(value: unknown, defaultMaxPages: number): SocialArmCaps {
  const record = isRecord(value) ? value : {};
  return {
    maxItems:
      boundedNonNegativeInteger(record['maxItems'], MAX_SOCIAL_ARM_CAPS.maxItems) ??
      DEFAULT_SOCIAL_ARM_CAPS.maxItems,
    maxPages:
      boundedInteger(record['maxPages'], 1, MAX_SOCIAL_ARM_CAPS.maxPages) ?? defaultMaxPages,
    maxDetailPosts:
      boundedInteger(record['maxDetailPosts'], 1, MAX_SOCIAL_ARM_CAPS.maxDetailPosts) ??
      DEFAULT_SOCIAL_ARM_CAPS.maxDetailPosts,
    maxCommentsPerPost:
      boundedInteger(record['maxCommentsPerPost'], 1, MAX_SOCIAL_ARM_CAPS.maxCommentsPerPost) ??
      DEFAULT_SOCIAL_ARM_CAPS.maxCommentsPerPost,
    maxComments:
      boundedNonNegativeInteger(record['maxComments'], MAX_SOCIAL_ARM_CAPS.maxComments) ??
      DEFAULT_SOCIAL_ARM_CAPS.maxComments,
  };
}

/**
 * Reads a `social.capture.arm` request.
 *
 * The bridge already rejects conflicting ids and malformed subjects; this
 * layer adds the mode and the bounded caps the runner sent. A task arm always
 * has a depth (the dispatcher sends it); a session arm defaults to
 * `posts_metrics_comments` so comments are available when the user opens a
 * detail page.
 */
export function parseSocialArmConfig(message: unknown): SocialArmConfig | undefined {
  const base = parseSocialCaptureArm(message);
  if (base === undefined) {
    return undefined;
  }

  const mode =
    base.taskId !== undefined ? 'task' : base.sessionId !== undefined ? 'session' : undefined;
  if (mode === undefined) {
    return undefined;
  }

  const record = message as Record<string, unknown>;
  const query = record['query'];
  const depth = base.depth ?? (mode === 'session' ? 'posts_metrics_comments' : undefined);
  if (depth === undefined) {
    return undefined;
  }

  const seenPostIds = readBoundedStrings(record['seenPostIds'], 500, 200);
  const seenCommentIds = readBoundedStrings(record['seenCommentIds'], 1_000, 200);
  const phase =
    record['phase'] === 'search' || record['phase'] === 'detail' ? record['phase'] : undefined;
  return {
    ...base,
    mode,
    depth,
    caps: readCaps(
      record['caps'],
      mode === 'session' ? SOCIAL_SESSION_MAX_SCROLL_STEPS : DEFAULT_SOCIAL_ARM_CAPS.maxPages,
    ),
    ...(phase === undefined ? {} : { phase }),
    ...(typeof query === 'string' && query.trim().length > 0 && query.length <= 200
      ? { query: query.trim() }
      : {}),
    ...(seenPostIds === undefined ? {} : { seenPostIds }),
    ...(seenCommentIds === undefined ? {} : { seenCommentIds }),
  };
}

function readBoundedStrings(
  value: unknown,
  maximum: number,
  maximumLength: number,
): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value
    .filter(
      (entry): entry is string =>
        typeof entry === 'string' && entry.length > 0 && entry.length <= maximumLength,
    )
    .slice(0, maximum);
  return items.length === 0 ? undefined : items;
}

/** Answers TabManager's `pi.content.ping` with the current document URL. */
export function respondToContentPing(
  message: unknown,
  href: string,
): { ready: true; url: string } | undefined {
  if (!isRecord(message) || message['type'] !== CONTENT_PING_MESSAGE) {
    return undefined;
  }
  return { ready: true, url: href };
}

/** Reads a background → content batch acknowledgement. */
export function parseSocialCaptureAckMessage(message: unknown): SocialCaptureAck | undefined {
  if (!isRecord(message) || message['type'] !== SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE) {
    return undefined;
  }
  const parsed = SocialCaptureAckSchema.safeParse(message['ack']);
  return parsed.success ? parsed.data : undefined;
}

/** Programmatic scrolls are not user input and must not pause capture. */
export function isTrustedUserInput(event: { isTrusted?: boolean }): boolean {
  return event.isTrusted === true;
}

/** Queue operations the sender needs; `SocialCaptureQueue` satisfies it. */
export interface SocialBatchQueuePort {
  drainPayload(input: {
    mode: 'task' | 'session';
    taskId?: string;
    sessionId?: string;
  }): Promise<SocialCaptureBatchPayload | undefined>;
  ack(batchId: string): Promise<number>;
  pendingCount(): Promise<number>;
}

export interface SocialBatchSenderOptions {
  queue: SocialBatchQueuePort;
  /** Sends one content → background runtime message. */
  send: (message: unknown) => Promise<unknown>;
  mode: 'task' | 'session';
  platform: SocialPlatform;
  taskId?: string;
  sessionId?: string;
  /** Required on the first session batch; ignored in task mode. */
  session?: {
    subject: SocialCaptureSubject;
    query?: string;
  };
  pageUrl?: string;
  /** Monotonic clock in milliseconds; defaults to Date.now. */
  now?: () => number;
  createDoneBatchId?: () => string;
  /** Streamed-record caps; enforced before a batch leaves the page. */
  maxPosts?: number;
  maxComments?: number;
  maxCommentsPerPost?: number;
  /** Bounded retries after a retryable desktop rejection. */
  maxAckRetries?: number;
  retryBaseDelayMs?: number;
  maxRetryDelayMs?: number;
  /** Bound on waiting for outstanding acks before sending the done marker. */
  idleTimeoutMs?: number;
  /** Bound on waiting for an in-flight flush during disposal. Defaults to 5 s. */
  disposeTimeoutMs?: number;
  pollIntervalMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface SocialBatchSender {
  /** Requests a drain after a normalizer accepted records/comments. */
  notifyAccepted(): void;
  /** Sends at most one non-done batch; never duplicates an in-flight batch. */
  flush(): Promise<void>;
  /**
   * Applies one desktop acknowledgement: accepted releases the batch,
   * retryable rejections retry with backoff, permanent rejections drop it.
   */
  ack(ack: SocialCaptureAck): Promise<boolean>;
  /** Drops pending entries at capture start, even with an in-flight batch. */
  clearQueue(): Promise<number>;
  /** Repeatedly drops pending entries until none remain (bounded). */
  forceClearQueue(): Promise<number>;
  /**
   * Waits (bounded) for outstanding batches, then sends one empty done marker
   * with a unique batchId so the dispatcher/desktop can finalize the run.
   */
  finish(): Promise<SocialCaptureBatchPayload | undefined>;
  pendingCount(): Promise<number>;
  inFlightBatchId(): string | undefined;
  /** Unique records/comments that left the page for this capture phase. */
  streamedCounts(): { posts: number; comments: number };
  /** Bounded warnings accumulated by the sender (rejections, idle timeout). */
  warnings(): readonly string[];
  /** Stops retries, waits for any in-flight flush, and ignores later sends. */
  dispose(): Promise<void>;
}

const DEFAULT_IDLE_TIMEOUT_MS = 15_000;
const DEFAULT_DISPOSE_TIMEOUT_MS = 5_000;
const DEFAULT_POLL_INTERVAL_MS = 100;
const DEFAULT_MAX_ACK_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;
const MAX_DRAIN_ITERATIONS = 20;
const MAX_WARNINGS = 50;

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Creates the one-at-a-time queue sender for a capture phase.
 *
 * Intermediate batches always carry `done: false`; only `finish` emits the
 * done marker, so a drained queue during the search phase cannot make the
 * dispatcher finalize before detail navigation runs. The sender keeps a single
 * in-flight batch id (no unbounded maps) and relies on `queue.ack` to release
 * records, which makes a lost send retryable with the same batchId.
 *
 * Caps are enforced here, before a batch leaves the page: records beyond
 * `maxPosts`/`maxComments` are filtered out of the payload and released with
 * their batch, so a streamed session cannot exceed the arm caps even when the
 * controller has not consumed those records yet.
 */
export function createSocialBatchSender(options: SocialBatchSenderOptions): SocialBatchSender {
  const { queue, send, mode, platform } = options;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const disposeTimeoutMs = options.disposeTimeoutMs ?? DEFAULT_DISPOSE_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const createDoneBatchId = options.createDoneBatchId ?? (() => `social-batch:done:${newId()}`);
  const maxPosts = options.maxPosts ?? Number.POSITIVE_INFINITY;
  const maxComments = options.maxComments ?? Number.POSITIVE_INFINITY;
  const maxCommentsPerPost = options.maxCommentsPerPost ?? Number.POSITIVE_INFINITY;
  const maxAckRetries = options.maxAckRetries ?? DEFAULT_MAX_ACK_RETRIES;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;

  let correlation: { taskId: string } | { sessionId: string };
  if (mode === 'task') {
    const taskId = options.taskId;
    if (taskId === undefined || taskId.length === 0) {
      throw new TypeError('a task batch sender requires a taskId');
    }
    correlation = { taskId };
  } else {
    const sessionId = options.sessionId;
    if (sessionId === undefined || sessionId.length === 0) {
      throw new TypeError('a session batch sender requires a sessionId');
    }
    correlation = { sessionId };
  }

  let inFlight: string | undefined;
  let lastSent: SocialCaptureBatchPayload | undefined;
  let retryPayload: SocialCaptureBatchPayload | undefined;
  let retryAttempts = 0;
  let retryAfter = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let sessionAttached = false;
  let finishing = false;
  let finished = false;
  let donePayload: SocialCaptureBatchPayload | undefined;
  let maxBatchIndex = -1;
  let flushChain: Promise<void> = Promise.resolve();
  const seenPosts = new Set<string>();
  const seenComments = new Set<string>();
  /** comment counts per platform:postExternalId, bounded by streamed comments. */
  const commentsPerPost = new Map<string, number>();
  const warnings: string[] = [];

  function addWarning(warning: string): void {
    if (warnings.length >= MAX_WARNINGS) {
      return;
    }
    const text = warning.trim();
    if (text.length > 0) {
      warnings.push(text.slice(0, 500));
    }
  }

  function clearRetryTimer(): void {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  }

  function clearRetryState(): void {
    clearRetryTimer();
    retryPayload = undefined;
    retryAttempts = 0;
    retryAfter = 0;
  }

  function sessionField():
    | { session: NonNullable<SocialBatchSenderOptions['session']> }
    | undefined {
    return mode === 'session' && !sessionAttached && options.session !== undefined
      ? { session: options.session }
      : undefined;
  }

  function capturedAt(): string {
    return new Date(now()).toISOString();
  }

  function recordSent(payload: SocialCaptureBatchPayload): void {
    for (const record of payload.records) {
      seenPosts.add(`${record.platform}:${record.externalId}`);
    }
    for (const comment of payload.comments ?? []) {
      seenComments.add(`${comment.platform}:${comment.externalId}`);
      const key = `${comment.platform}:${comment.postExternalId}`;
      commentsPerPost.set(key, (commentsPerPost.get(key) ?? 0) + 1);
    }
  }

  function filterForCaps(drained: SocialCaptureBatchPayload): {
    records: SocialCaptureRecord[];
    comments: SocialCaptureComment[];
  } {
    let postBudget = Math.max(0, maxPosts - seenPosts.size);
    const records: SocialCaptureRecord[] = [];
    for (const record of drained.records) {
      const key = `${record.platform}:${record.externalId}`;
      if (seenPosts.has(key) || postBudget <= 0) {
        continue;
      }
      postBudget -= 1;
      records.push(record);
    }

    let commentBudget = Math.max(0, maxComments - seenComments.size);
    const comments: SocialCaptureComment[] = [];
    const pendingPerPost = new Map<string, number>();
    for (const comment of drained.comments ?? []) {
      const key = `${comment.platform}:${comment.externalId}`;
      if (seenComments.has(key) || commentBudget <= 0) {
        continue;
      }
      const postKey = `${comment.platform}:${comment.postExternalId}`;
      const used = commentsPerPost.get(postKey) ?? 0;
      const pending = pendingPerPost.get(postKey) ?? 0;
      if (used + pending >= maxCommentsPerPost) {
        continue;
      }
      pendingPerPost.set(postKey, pending + 1);
      commentBudget -= 1;
      comments.push(comment);
    }
    return { records, comments };
  }

  async function sendPayload(payload: SocialCaptureBatchPayload): Promise<boolean> {
    if (finished) {
      return false;
    }
    inFlight = payload.batchId;
    try {
      await send({ type: SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE, payload });
      lastSent = payload;
      if (payload.mode === 'session') {
        sessionAttached = true;
      }
      return true;
    } catch {
      // The background worker may be restarting; the same batch is retried by
      // the next accept, flush or finish. Records stay queued.
      inFlight = undefined;
      return false;
    }
  }

  async function drainOnce(): Promise<SocialCaptureBatchPayload | undefined> {
    try {
      return await queue.drainPayload(
        'taskId' in correlation
          ? { mode: 'task', taskId: correlation.taskId }
          : { mode: 'session', sessionId: correlation.sessionId },
      );
    } catch {
      return undefined;
    }
  }

  async function releaseBatch(batchId: string): Promise<number> {
    try {
      return await queue.ack(batchId);
    } catch {
      return 0;
    }
  }

  async function flushOnce(): Promise<void> {
    if (finished || inFlight !== undefined || now() < retryAfter) {
      return;
    }

    if (retryPayload !== undefined) {
      const payload = retryPayload;
      retryPayload = undefined;
      await sendPayload(payload);
      return;
    }

    for (let iteration = 0; iteration < MAX_DRAIN_ITERATIONS; iteration += 1) {
      const drained = await drainOnce();
      if (finished || drained === undefined) {
        return;
      }

      const filtered = filterForCaps(drained);
      if (filtered.records.length === 0 && filtered.comments.length === 0) {
        // Every entry is beyond the streamed caps; release the batch instead of
        // leaving it pending forever.
        await releaseBatch(drained.batchId);
        continue;
      }

      const candidate = {
        ...drained,
        records: filtered.records,
        comments: filtered.comments,
        done: false,
        ...sessionField(),
      };
      const parsed = SocialCaptureBatchPayloadSchema.safeParse(candidate);
      if (!parsed.success) {
        // A malformed item is a normalizer bug; dropping it keeps capture alive.
        return;
      }

      if (finished) {
        return;
      }
      maxBatchIndex = Math.max(maxBatchIndex, parsed.data.batchIndex);
      const sent = await sendPayload(parsed.data);
      if (sent) {
        recordSent(parsed.data);
      }
      return;
    }
  }

  function enqueueFlush(): Promise<void> {
    const run = flushChain.then(
      () => flushOnce(),
      () => flushOnce(),
    );
    flushChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function pendingCount(): Promise<number> {
    try {
      return await queue.pendingCount();
    } catch {
      return 0;
    }
  }

  async function waitForQueueIdle(): Promise<boolean> {
    const deadline = now() + idleTimeoutMs;
    await enqueueFlush();
    for (;;) {
      const pending = await pendingCount();
      if (finished) {
        return true;
      }
      if (inFlight === undefined && pending === 0) {
        return true;
      }
      if (now() >= deadline) {
        return false;
      }
      if (inFlight === undefined) {
        await enqueueFlush();
      }
      await sleep(pollIntervalMs);
    }
  }

  return {
    notifyAccepted(): void {
      if (finished || finishing) {
        return;
      }
      void enqueueFlush();
    },

    async flush(): Promise<void> {
      await enqueueFlush();
    },

    async ack(ack: SocialCaptureAck): Promise<boolean> {
      const batchId = ack.batchId;
      if (ack.status === 'accepted') {
        // An accepted ack may arrive before our own scheduled retry timer
        // (for example when the dispatcher's retry was accepted first). Cancel
        // that timer even when it no longer matches the in-flight id, or the
        // stale retry would resend an already-acknowledged batch forever.
        if (retryPayload?.batchId === batchId) {
          clearRetryState();
        }
        const removed = await releaseBatch(batchId);
        if (inFlight === batchId) {
          inFlight = undefined;
          clearRetryState();
        }
        if (!finished) {
          void enqueueFlush();
        }
        return removed > 0;
      }

      if (inFlight !== batchId) {
        if (!ack.retryable) {
          // A permanent rejection must release the queue entry and warn even
          // when the retry payload was already consumed by a failed send.
          const removed = await releaseBatch(batchId);
          addWarning(
            `batch ${batchId} was rejected by the desktop${ack.errorCode === undefined ? '' : ` (${ack.errorCode})`}`,
          );
          if (retryPayload?.batchId === batchId) {
            clearRetryState();
          }
          if (!finished) {
            void enqueueFlush();
          }
          return removed > 0;
        }
        return false;
      }

      // Rejection: stop counting this batch as in flight either way.
      inFlight = undefined;
      if (ack.retryable && retryAttempts < maxAckRetries) {
        retryAttempts += 1;
        const delay = Math.min(maxRetryDelayMs, retryBaseDelayMs * 2 ** (retryAttempts - 1));
        retryAfter = now() + delay;
        retryPayload = lastSent;
        clearRetryTimer();
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          if (!finished) {
            void enqueueFlush();
          }
        }, delay);
        return false;
      }

      // Permanent rejection: drop the batch, keep the rest of the capture.
      const removed = await releaseBatch(batchId);
      addWarning(
        `batch ${batchId} was rejected by the desktop${ack.errorCode === undefined ? '' : ` (${ack.errorCode})`}`,
      );
      clearRetryState();
      if (!finished) {
        void enqueueFlush();
      }
      return removed > 0;
    },
    async clearQueue(): Promise<number> {
      // The in-flight batch was already sent; its local queue entries are safe
      // to drop for a reset, and no further send should depend on them.
      inFlight = undefined;
      clearRetryState();
      let removed = 0;
      for (let iteration = 0; iteration < MAX_DRAIN_ITERATIONS; iteration += 1) {
        const drained = await drainOnce();
        if (drained === undefined) {
          break;
        }
        removed += await releaseBatch(drained.batchId);
      }
      return removed;
    },

    async forceClearQueue(): Promise<number> {
      inFlight = undefined;
      clearRetryState();
      let removed = 0;
      for (let iteration = 0; iteration < MAX_DRAIN_ITERATIONS * 5; iteration += 1) {
        const drained = await drainOnce();
        if (drained === undefined) {
          break;
        }
        removed += await releaseBatch(drained.batchId);
      }
      return removed;
    },

    async finish(): Promise<SocialCaptureBatchPayload | undefined> {
      if (mode === 'task') {
        // The dispatcher owns the single task done marker after every phase.
        // Finishing here only drains the page queue; emitting a content done
        // marker would finalize the desktop run before detail batches exist.
        if (finished) {
          return undefined;
        }
        if (finishing) {
          while (finishing) {
            await sleep(pollIntervalMs);
          }
          return undefined;
        }
        finishing = true;
        const idle = await waitForQueueIdle();
        finishing = false;
        finished = true;
        if (!idle) {
          addWarning(
            'QUEUE_IDLE_TIMEOUT: some captured records could not be sent before the phase ended',
          );
        }
        clearRetryState();
        return undefined;
      }

      if (donePayload !== undefined) {
        return donePayload;
      }
      if (finishing) {
        // A second finish waits for the first one instead of sending two markers.
        while (finishing) {
          await sleep(pollIntervalMs);
        }
        if (donePayload !== undefined) {
          return donePayload;
        }
      }

      finishing = true;
      const idle = await waitForQueueIdle();
      if (finished) {
        finishing = false;
        return donePayload;
      }
      if (!idle) {
        addWarning(
          'QUEUE_IDLE_TIMEOUT: some captured records could not be sent before the session ended',
        );
      }

      const candidate = {
        batchId: createDoneBatchId(),
        ...correlation,
        platform,
        mode,
        batchIndex: maxBatchIndex + 1,
        records: [],
        comments: [],
        done: true,
        warnings: warnings.slice(0, MAX_WARNINGS),
        capturedAt: capturedAt(),
        ...(options.pageUrl === undefined ? {} : { pageUrl: options.pageUrl }),
        ...sessionField(),
      };
      const parsed = SocialCaptureBatchPayloadSchema.safeParse(candidate);
      if (!parsed.success) {
        finishing = false;
        return undefined;
      }

      if (await sendPayload(parsed.data)) {
        donePayload = parsed.data;
        finished = true;
      }
      finishing = false;
      return donePayload;
    },

    pendingCount,

    inFlightBatchId(): string | undefined {
      return inFlight;
    },

    streamedCounts(): { posts: number; comments: number } {
      return { posts: seenPosts.size, comments: seenComments.size };
    },

    warnings(): readonly string[] {
      return [...warnings];
    },

    async dispose(): Promise<void> {
      finished = true;
      clearRetryState();
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          flushChain.catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              timedOut = true;
              resolve();
            }, disposeTimeoutMs);
          }),
        ]);
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
      if (timedOut) {
        addWarning(`DISPOSE_TIMEOUT: disposal waited ${disposeTimeoutMs}ms for an in-flight send`);
      }
    },
  };
}

/** Page-local counters, URLs and buffering state for one content script. */
export interface PageBookkeeping {
  beginReset(): void;
  reset(mode: 'task' | 'session'): void;
  abortReset(): void;
  stopBuffering(): void;
  isResetting(): boolean;
  buffering(): boolean;
  recordAccepted(posts: number, comments: number): void;
  addPostUrl(url: string): void;
  totals(): { posts: number; comments: number };
  postUrls(): readonly string[];
}

const DEFAULT_MAX_TRACKED_POST_URLS = 200;

export function createPageBookkeeping(
  maxPostUrls: number = DEFAULT_MAX_TRACKED_POST_URLS,
): PageBookkeeping {
  const limit = Math.max(1, maxPostUrls);
  let posts = 0;
  let comments = 0;
  let resetting = false;
  let sessionBuffering = false;
  const urls: string[] = [];

  return {
    beginReset(): void {
      resetting = true;
    },

    reset(mode: 'task' | 'session'): void {
      posts = 0;
      comments = 0;
      urls.length = 0;
      resetting = false;
      // Only sessions stream records to the desktop as they are discovered.
      sessionBuffering = mode === 'session';
    },

    abortReset(): void {
      resetting = false;
      sessionBuffering = false;
    },

    stopBuffering(): void {
      sessionBuffering = false;
    },

    isResetting(): boolean {
      return resetting;
    },

    buffering(): boolean {
      return sessionBuffering;
    },

    recordAccepted(postsDelta: number, commentsDelta: number): void {
      // Pre-arm results that normalize while the reset is draining belong to
      // the previous page phase; ignore their counters.
      if (resetting) {
        return;
      }
      posts += Math.max(0, postsDelta);
      comments += Math.max(0, commentsDelta);
    },

    addPostUrl(url: string): void {
      if (resetting || urls.includes(url)) {
        return;
      }
      urls.push(url);
      while (urls.length > limit) {
        urls.shift();
      }
    },

    totals(): { posts: number; comments: number } {
      return { posts, comments };
    },

    postUrls(): readonly string[] {
      return [...urls];
    },
  };
}

/** Bounded per-task set of post/comment keys shared across page phases. */
export interface TaskSeenTracker {
  seed(captureKey: string, postIds?: readonly string[], commentIds?: readonly string[]): void;
  /** Returns true when the key is new for this capture, false when seen. */
  checkAndMark(captureKey: string, kind: 'post' | 'comment', key: string): boolean;
}

const MAX_SEEN_TASKS = 50;
const MAX_SEEN_KEYS_PER_TASK = 2_000;

export function createTaskSeenTracker(): TaskSeenTracker {
  const tasks = new Map<string, { posts: Set<string>; comments: Set<string> }>();

  function entryFor(captureKey: string): { posts: Set<string>; comments: Set<string> } {
    const existing = tasks.get(captureKey);
    if (existing !== undefined) {
      // Refresh insertion order so the oldest idle task is evicted first.
      tasks.delete(captureKey);
      tasks.set(captureKey, existing);
      return existing;
    }
    const created = { posts: new Set<string>(), comments: new Set<string>() };
    tasks.set(captureKey, created);
    while (tasks.size > MAX_SEEN_TASKS) {
      const oldest = tasks.keys().next();
      if (oldest.done === true) {
        break;
      }
      tasks.delete(oldest.value);
    }
    return created;
  }

  function fill(set: Set<string>, keys: readonly string[] | undefined): void {
    if (keys === undefined) {
      return;
    }
    for (const key of keys.slice(0, MAX_SEEN_KEYS_PER_TASK)) {
      set.add(key);
    }
  }

  return {
    seed(captureKey, postIds, commentIds): void {
      const entry = entryFor(captureKey);
      fill(entry.posts, postIds);
      fill(entry.comments, commentIds);
    },

    checkAndMark(captureKey, kind, key): boolean {
      const entry = entryFor(captureKey);
      const set = kind === 'post' ? entry.posts : entry.comments;
      if (set.has(key)) {
        return false;
      }
      set.add(key);
      while (set.size > MAX_SEEN_KEYS_PER_TASK) {
        const oldest = set.values().next();
        if (oldest.done === true) {
          break;
        }
        set.delete(oldest.value);
      }
      return true;
    },
  };
}
/** Builds one task phase-complete runtime message, including sender warnings. */
export function buildPhaseCompleteMessage(input: {
  type: string;
  taskId: string;
  postUrls?: readonly string[];
  pageUrl?: string;
  warnings?: readonly string[];
}): Record<string, unknown> {
  const warnings = (input.warnings ?? []).slice(0, 50);
  return {
    type: input.type,
    taskId: input.taskId,
    ...(input.postUrls === undefined ? {} : { postUrls: input.postUrls.slice(0, 100) }),
    ...(input.pageUrl === undefined ? {} : { pageUrl: input.pageUrl }),
    ...(warnings.length === 0 ? {} : { warnings: [...warnings] }),
  };
}

/** Result of one capture-start queue reset. */
export interface ResetCaptureQueueResult {
  removed: number;
  pending: number;
  ok: boolean;
  /** True when a newer capture generation superseded this reset. */
  stale: boolean;
}

/** Serializes reset attempts so two generations never clear the queue at once. */
export interface ResetSequencer {
  /** Runs after every earlier reset, even when an earlier reset fails. */
  run<T>(operation: () => Promise<T>): Promise<T>;
}

export function createResetSequencer(): ResetSequencer {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(operation: () => Promise<T>): Promise<T> {
      const run = tail.then(operation, operation);
      tail = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
}

export type ResetGateOutcome = 'open' | 'aborted' | 'timeout';

/** Gates post-arm normalizer results until the queue reset has finished. */
export interface ResetGate {
  begin(): void;
  wait(timeoutMs: number): Promise<ResetGateOutcome>;
  open(): void;
  abort(): void;
}

export function createResetGate(): ResetGate {
  let state: 'idle' | 'closed' | 'open' | 'aborted' = 'idle';
  let waiters: ((outcome: ResetGateOutcome) => void)[] = [];

  function settle(outcome: 'open' | 'aborted'): void {
    state = outcome;
    for (const resolve of waiters) {
      resolve(outcome);
    }
    waiters = [];
  }

  return {
    begin(): void {
      state = 'closed';
    },

    wait(timeoutMs: number): Promise<ResetGateOutcome> {
      if (state === 'idle' || state === 'open') {
        return Promise.resolve('open');
      }
      if (state === 'aborted') {
        return Promise.resolve('aborted');
      }
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(
          () => {
            if (!settled) {
              settled = true;
              resolve('timeout');
            }
          },
          Math.max(1, timeoutMs),
        );
        waiters.push((outcome) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(outcome);
          }
        });
      });
    },

    open(): void {
      if (state === 'closed') {
        settle('open');
      } else if (state === 'idle') {
        state = 'open';
      }
    },

    abort(): void {
      if (state === 'closed') {
        settle('aborted');
      } else if (state === 'idle') {
        state = 'aborted';
      }
    },
  };
}

/** Uses the runner's arm phase first; only URL arms fall back to page kind. */
export function resolveDetailPhase(
  config: Pick<SocialArmConfig, 'phase'>,
  pageKind: 'search' | 'detail' | 'unknown',
): boolean {
  return config.phase === undefined ? pageKind === 'detail' : config.phase === 'detail';
}

const MAX_RESET_ITERATIONS = 20;

export async function resetCaptureQueue(options: {
  waitForAcceptChain: () => Promise<void>;
  clearQueue: () => Promise<number>;
  onCleared: () => void;
  /** When supplied, the reset repeats until no pending entries remain. */
  pendingCount?: () => Promise<number>;
  /** Last-resort drop for entries that survived the bounded passes. */
  forceClear?: () => Promise<number>;
  /** A newer capture stops this reset before it touches the shared queue. */
  isCurrent?: () => boolean;
}): Promise<ResetCaptureQueueResult> {
  const isCurrent = options.isCurrent ?? (() => true);
  const stale = (removed: number, pending = 0): ResetCaptureQueueResult => ({
    removed,
    pending,
    ok: false,
    stale: true,
  });

  let removed = 0;
  for (let iteration = 0; iteration < MAX_RESET_ITERATIONS; iteration += 1) {
    await options.waitForAcceptChain();
    if (!isCurrent()) {
      return stale(removed);
    }
    removed += await options.clearQueue();
    if (!isCurrent()) {
      return stale(removed);
    }
    if (options.pendingCount === undefined) {
      options.onCleared();
      return { removed, pending: 0, ok: true, stale: false };
    }
    if ((await options.pendingCount()) === 0) {
      if (!isCurrent()) {
        return stale(removed);
      }
      options.onCleared();
      return { removed, pending: 0, ok: true, stale: false };
    }
  }

  if (options.pendingCount !== undefined) {
    if (!isCurrent()) {
      return stale(removed);
    }
    if (options.forceClear !== undefined) {
      removed += await options.forceClear();
    }
    if (!isCurrent()) {
      return stale(removed);
    }
    const pending = (await options.pendingCount()) ?? 0;
    if (!isCurrent()) {
      return stale(removed, pending);
    }
    if (pending === 0) {
      options.onCleared();
      return { removed, pending: 0, ok: true, stale: false };
    }
    console.warn(`[social-wiring] queue reset left ${pending} pending entries after force clear`);
    return { removed, pending, ok: false, stale: false };
  }

  if (!isCurrent()) {
    return stale(removed);
  }
  options.onCleared();
  return { removed, pending: 0, ok: true, stale: false };
}
