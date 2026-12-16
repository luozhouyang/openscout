import {
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_MAX_COMMENTS,
  SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
  SOCIAL_CAPTURE_BATCH_MAX_WARNINGS,
  SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE,
  SocialCaptureAckSchema,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureStatusSchema,
  SocialCaptureTaskSchema,
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureStatus,
  type SocialCaptureTask,
  type SocialPlatform,
} from '@product-scout/contracts';
import { AppError, newId } from '@product-scout/shared';
import { browser } from 'wxt/browser';

import type { TabManager } from '../../host/execution/tab-manager.ts';
import { SOCIAL_CAPTURE_ARM_MESSAGE, type SocialCaptureDepth } from '../../host/social/bridge.ts';
import { socialAdapterRegistry, type SocialAdapterRegistry } from './adapters/registry.ts';
import { UNSUPPORTED_ADAPTER_VERSION } from './adapters/types.ts';
import {
  SocialTaskCapacityError,
  SocialTaskStore,
  isSocialTaskTerminal,
  type SocialTaskState,
} from '../../host/storage/social-task-store.ts';
import { socialBatchEnvelope, socialStatusEnvelope } from './wire.ts';

/** Content → background message carrying one `SocialCaptureBatchPayload`. */
export const SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE = SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE;
/** Content → background message carrying one `SocialCaptureStatus`. */
export const SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE = SOCIAL_CAPTURE_STATUS_ENVELOPE_TYPE;
/** Content → background: the search/list phase has no more result pages. */
export const SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE = 'social.capture.search-complete';
/** Content → background: one opened detail page finished capturing. */
export const SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE = 'social.capture.detail-complete';

/** A search phase that never reports completion is abandoned after this bound. */
export const SOCIAL_TASK_DEFAULT_SEARCH_TIMEOUT_MS = 60_000;

/** Detail navigation pauses between 2 and 5 seconds, matching session pacing. */
export const SOCIAL_TASK_DETAIL_PACE_MIN_MS = 2_000;
export const SOCIAL_TASK_DETAIL_PACE_MAX_MS = 5_000;

/** A batch not acknowledged within this interval is reported as a warning. */
export const SOCIAL_TASK_DEFAULT_ACK_TIMEOUT_MS = 15_000;
/** A detail page that never reports completion is abandoned after this bound. */
export const SOCIAL_TASK_DEFAULT_DETAIL_TIMEOUT_MS = 60_000;
/** One retry after a retryable rejection; a second rejection becomes an error. */
export const SOCIAL_TASK_DEFAULT_MAX_ACK_ATTEMPTS = 2;
export const SOCIAL_TASK_DEFAULT_ACK_RETRY_DELAY_MS = 1_000;
/** Pending acknowledgements kept at once. Capacity failures reject the task. */
export const SOCIAL_TASK_MAX_PENDING_ACKS = 200;
/** Pending acknowledgements kept per task; a task cannot evict another's ack. */
export const SOCIAL_TASK_MAX_PENDING_ACKS_PER_TASK = 50;
/** Wire maxima from design §4.2. */
export const SOCIAL_TASK_MAX_DETAIL_POSTS = 30;

/** Default caps sent to the content script; callers may lower them. */
export const SOCIAL_TASK_DEFAULT_CAPS = {
  maxItems: 100,
  maxPages: 5,
  maxDetailPosts: 10,
  maxCommentsPerPost: 100,
  maxComments: 500,
} as const;

/** Caps carried by one `social.capture.arm` request. */
export interface SocialCaptureArmCaps {
  maxItems: number;
  maxPages: number;
  maxDetailPosts: number;
  maxCommentsPerPost: number;
  maxComments: number;
}

/** Runtime arm request sent to the content script of an owned tab. */
export interface SocialCaptureArmRequest {
  type: typeof SOCIAL_CAPTURE_ARM_MESSAGE;
  taskId: string;
  depth: SocialCaptureDepth;
  caps: SocialCaptureArmCaps;
  subject?: SocialCaptureTask['subject'];
  /** Which capture phase this tab runs; omitted when the URL decides. */
  phase?: 'search' | 'detail';
  /** Bounded keys already captured by earlier phases (cross-page dedupe). */
  seenPostIds?: string[];
  seenCommentIds?: string[];
}

export interface SocialTaskDispatcherOptions {
  tabs: TabManager;
  /** Sends a validated extension → desktop envelope. */
  sendEnvelope: (envelope: MessageEnvelope) => void;
  /** Adapter registry used to build search URLs and cross-check detail hosts. */
  registry?: SocialAdapterRegistry;
  /** Injected so tests and the background can share one store. */
  store?: SocialTaskStore;
  now?: () => string;
  random?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /**
   * Sends one runtime message to an owned tab. Defaults to
   * `browser.tabs.sendMessage`; TabManager exposes readiness and closing but
   * not a public send in the current tree.
   */
  sendToTab?: (tabId: number, message: unknown) => Promise<unknown>;
  ackTimeoutMs?: number;
  maxAckAttempts?: number;
  ackRetryDelayMs?: number;
  maxPendingAcks?: number;
  maxPendingAcksPerTask?: number;
  /** Bounded wait for one social.capture.detail-complete. Defaults to 60 s. */
  detailTimeoutMs?: number;
  /** Bounded wait for social.capture.search-complete. Defaults to 60 s. */
  searchTimeoutMs?: number;
  /** Verifies an owned detail tab still exists before arming it. */
  tabExists?: (tabId: number) => Promise<boolean>;
}

export interface SocialTaskDispatcher {
  /**
   * Validates and starts one task. Resolves once the target tab is armed; the
   * rest of the capture is event-driven through `handleContentMessage`.
   */
  accept(task: SocialCaptureTask): Promise<void>;
  /** Stops a task immediately, closing every tab it owns. */
  cancel(taskId: string): Promise<void>;
  /** Applies one desktop batch acknowledgement by `batchId`. */
  handleAck(ack: SocialCaptureAck): void;
  /** Routes one plain runtime message received from a content script. */
  handleContentMessage(taskId: string, message: unknown, senderTabId?: number): Promise<void>;
  /**
   * Compatibility helper for callers that hold a batch payload and not its
   * message envelope. The payload's taskId selects the task.
   */
  handleBatchFromContent(payload: unknown): Promise<void>;
  /** Current in-memory task state, or undefined for an unknown id. */
  status(taskId: string): SocialTaskState | undefined;
  /** Finalizes a task whose owned search/detail tab the user closed. */
  handleTabClosed(tabId: number): void;
}

interface PendingAck {
  batchId: string;
  taskId: string;
  payload: SocialCaptureBatchPayload;
  attempts: number;
  deadlineMs: number;
  /** Bounded timer that releases the completion gate when the ack is lost. */
  timer: ReturnType<typeof setTimeout> | undefined;
}

type DetailOutcome =
  | { status: 'completed' }
  | { status: 'failed'; errorCode: string; message: string }
  | { status: 'cancelled' }
  | { status: 'timed-out' }
  | { status: 'fatal'; errorCode: string; message: string };

const FATAL_ERROR_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'FORBIDDEN',
  'CAPTCHA',
  'BLOCKED',
  'AUTH_STATE_MISMATCH',
  'UNAUTHORIZED',
]);

const FATAL_REASON_FRAGMENTS: readonly [RegExp, string][] = [
  [/429|RATE_LIMIT|TOO_MANY/i, 'RATE_LIMITED'],
  [/403|FORBIDDEN|ACCESS_DENIED/i, 'FORBIDDEN'],
  [/CAPTCHA|CHALLENGE/i, 'CAPTCHA'],
  [/AUTH|UNAUTHORIZED/i, 'AUTH_STATE_MISMATCH'],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedString(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const code = error['code'];
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

/**
 * Maps an arbitrary content/HTTP code onto a stable, bounded code.
 *
 * Anti-bot and auth failures are fatal by contract: the dispatcher stops and
 * never retries them. Other codes are retained so the desktop can explain a
 * partial capture.
 */
export function stableContentErrorCode(raw: string | undefined): {
  code: string;
  fatal: boolean;
} {
  if (raw === undefined || raw.trim() === '') {
    return { code: 'CAPTURE_FAILED', fatal: false };
  }

  const upper = raw.trim().toUpperCase();
  if (FATAL_ERROR_CODES.has(upper)) {
    return { code: upper, fatal: true };
  }
  for (const [pattern, code] of FATAL_REASON_FRAGMENTS) {
    if (pattern.test(upper)) {
      return { code, fatal: true };
    }
  }

  const normalized = upper.replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return {
    code: boundedString(normalized.length === 0 ? 'CAPTURE_FAILED' : normalized, 64),
    fatal: false,
  };
}

function isFatalCode(code: string | undefined): boolean {
  if (code === undefined) {
    return false;
  }
  return stableContentErrorCode(code).fatal;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Sends one runtime message into an owned tab.
 *
 * TabManager currently keeps its transport private; accept any public
 * `send`/`sendMessage` it exposes (which also keeps fakes simple) and fall
 * back to the browser API.
 */
function defaultSendToTab(tabs: TabManager, tabId: number, message: unknown): Promise<unknown> {
  const candidate = tabs as unknown as {
    send?: (id: number, payload: unknown) => Promise<unknown>;
    sendMessage?: (id: number, payload: unknown) => Promise<unknown>;
  };
  if (typeof candidate.send === 'function') {
    return candidate.send(tabId, message);
  }
  if (typeof candidate.sendMessage === 'function') {
    return candidate.sendMessage(tabId, message);
  }
  return browser.tabs.sendMessage(tabId, message) as Promise<unknown>;
}

/** Reads the contract payload from either a bare payload or `{ type, payload }`. */
function contentPayload(message: unknown): unknown {
  if (!isRecord(message)) {
    return message;
  }
  const payload = message['payload'];
  return isRecord(payload) ? payload : message;
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function issueMessages(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string[] {
  return issues.map((issue) => {
    const path = issue.path.join('.');
    return path.length > 0 ? `${path}: ${issue.message}` : issue.message;
  });
}

function armCaps(
  task: SocialCaptureTask,
  remaining?: { posts: number; comments: number },
): SocialCaptureArmCaps {
  const caps: SocialCaptureArmCaps = {
    maxItems: task.maxItems ?? SOCIAL_TASK_DEFAULT_CAPS.maxItems,
    maxPages: task.maxPages ?? SOCIAL_TASK_DEFAULT_CAPS.maxPages,
    maxDetailPosts: task.maxDetailPosts ?? SOCIAL_TASK_DEFAULT_CAPS.maxDetailPosts,
    maxCommentsPerPost: task.maxCommentsPerPost ?? SOCIAL_TASK_DEFAULT_CAPS.maxCommentsPerPost,
    maxComments: task.maxComments ?? SOCIAL_TASK_DEFAULT_CAPS.maxComments,
  };
  if (remaining === undefined) {
    return caps;
  }
  return {
    ...caps,
    maxItems: Math.max(0, Math.min(caps.maxItems, remaining.posts)),
    maxComments: Math.max(0, Math.min(caps.maxComments, remaining.comments)),
  };
}

function armRequest(
  task: SocialCaptureTask,
  depth: SocialCaptureDepth,
  remaining?: { posts: number; comments: number },
  seen?: { postIds: readonly string[]; commentIds: readonly string[] },
  phase?: 'search' | 'detail',
): SocialCaptureArmRequest {
  return {
    type: SOCIAL_CAPTURE_ARM_MESSAGE,
    taskId: task.taskId,
    depth,
    caps: armCaps(task, remaining),
    ...(task.subject === undefined ? {} : { subject: task.subject }),
    ...(phase === undefined ? {} : { phase }),
    // A detail page re-observes the focal post so its metrics/text can enrich
    // the search row. Suppressing it as "already seen" would drop the whole
    // point of detail navigation; the ingest path upserts by external id.
    ...(phase === 'detail' || seen === undefined || seen.postIds.length === 0
      ? {}
      : { seenPostIds: [...seen.postIds] }),
    ...(seen === undefined || seen.commentIds.length === 0
      ? {}
      : { seenCommentIds: [...seen.commentIds] }),
  };
}

function detailDepth(task: SocialCaptureTask): SocialCaptureDepth {
  return task.depth === 'posts_metrics_comments' ? 'posts_metrics_comments' : 'posts_metrics';
}

function requiresDetailNavigation(
  task: SocialCaptureTask,
  registry: SocialAdapterRegistry,
): boolean {
  if (task.depth === 'posts') {
    return false;
  }
  if (task.target.kind === 'search') {
    return true;
  }
  // A URL target can itself be a search/list page; it runs the same detail
  // plan after search-complete as an explicit search target.
  try {
    return registry.get(task.platform)?.matchesPage(new URL(task.target.url)) === 'search';
  } catch {
    return false;
  }
}

function statusProgress(state: SocialTaskState): {
  posts: number;
  comments: number;
  pages: number;
} {
  return {
    posts: state.progress.posts,
    comments: state.progress.comments,
    pages: state.progress.pages,
  };
}

function wireStatus(state: SocialTaskState): SocialCaptureStatus {
  // The contract has no `partial` status. A partial capture still finished,
  // so it is reported as completed with the reason in `message`; the desktop
  // computes its own partial run status from ingestion outcomes.
  const status = state.status === 'partial' ? 'completed' : state.status;
  const message =
    state.status === 'partial'
      ? boundedString(
          state.message ??
            `partial capture: ${state.errors.length} error${state.errors.length === 1 ? '' : 's'}`,
          500,
        )
      : state.message === undefined
        ? undefined
        : boundedString(state.message, 500);

  return {
    taskId: state.taskId,
    status,
    progress: statusProgress(state),
    ...(state.status === 'failed' && state.errorCode !== undefined
      ? { errorCode: boundedString(state.errorCode, 64) }
      : {}),
    ...(message === undefined ? {} : { message }),
  };
}

/**
 * Background runner for one externally dispatched social capture task.
 *
 * Flow (design §5.4):
 *   validate → create state → open target → wait for content ready →
 *   send `social.capture.arm` → forward content batches → wait for acks →
 *   on a search, sequentially capture up to `maxDetailPosts` detail tabs →
 *   on done, report the terminal status and close every owned tab.
 *
 * Content messages are treated as untrusted: every batch/status is validated
 * against its contract, the task id and platform are cross-checked, and detail
 * URLs must still resolve to the task's platform. The dispatcher never retries
 * a 429/403/captcha/auth stop.
 */
export function createSocialTaskDispatcher(
  options: SocialTaskDispatcherOptions,
): SocialTaskDispatcher {
  const tabs = options.tabs;
  const registry = options.registry ?? socialAdapterRegistry;
  const store =
    options.store ?? new SocialTaskStore(options.now === undefined ? {} : { now: options.now });
  const now = options.now ?? (() => new Date().toISOString());
  const random = options.random ?? (() => Math.random());
  const sleep = options.sleep ?? defaultSleep;
  const sendToTab =
    options.sendToTab ??
    ((tabId: number, message: unknown) => defaultSendToTab(tabs, tabId, message));
  const ackTimeoutMs = Math.max(1, options.ackTimeoutMs ?? SOCIAL_TASK_DEFAULT_ACK_TIMEOUT_MS);
  const maxAckAttempts = Math.max(
    1,
    options.maxAckAttempts ?? SOCIAL_TASK_DEFAULT_MAX_ACK_ATTEMPTS,
  );
  const ackRetryDelayMs = Math.max(
    0,
    options.ackRetryDelayMs ?? SOCIAL_TASK_DEFAULT_ACK_RETRY_DELAY_MS,
  );
  const detailTimeoutMs = Math.max(
    1,
    options.detailTimeoutMs ?? SOCIAL_TASK_DEFAULT_DETAIL_TIMEOUT_MS,
  );
  const searchTimeoutMs = Math.max(
    1,
    options.searchTimeoutMs ?? SOCIAL_TASK_DEFAULT_SEARCH_TIMEOUT_MS,
  );
  const tabExists =
    options.tabExists ??
    (async (tabId: number): Promise<boolean> => {
      try {
        await browser.tabs.get(tabId);
        return true;
      } catch {
        return false;
      }
    });
  const maxPendingAcks = Math.max(1, options.maxPendingAcks ?? SOCIAL_TASK_MAX_PENDING_ACKS);
  const maxPendingAcksPerTask = Math.max(
    1,
    options.maxPendingAcksPerTask ?? SOCIAL_TASK_MAX_PENDING_ACKS_PER_TASK,
  );

  const ownedTabs = new Map<string, Set<number>>();
  const pendingAcks = new Map<string, PendingAck>();
  const detailWaiters = new Map<string, (outcome: DetailOutcome) => void>();
  const detailLoops = new Set<string>();
  const runningAccepts = new Set<string>();
  /** Tasks whose content phases finished; the dispatcher still owes a done marker. */
  const phasesComplete = new Set<string>();
  /** taskId → batchId of the single dispatcher-owned done marker. */
  const doneMarkers = new Map<string, string>();
  /** taskId → initial search/URL tab. */
  const primaryTabs = new Map<string, number>();
  /** taskId → phase of the primary tab (URL targets learn it from the arm). */
  const primaryPhaseKinds = new Map<string, 'search' | 'detail'>();
  /** taskId → bounded primary-phase timer (search or URL capture). */
  const searchTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** taskId → the detail tab currently awaiting its completion message. */
  const activeDetailTabs = new Map<string, number>();
  /** taskId → bounded unique post/comment keys captured by earlier phases. */
  const seenPostKeys = new Map<string, string[]>();
  const seenCommentKeys = new Map<string, string[]>();

  function nowMs(): number {
    const parsed = Date.parse(now());
    return Number.isNaN(parsed) ? Date.now() : parsed;
  }

  function clearSearchTimer(taskId: string): void {
    const timer = searchTimers.get(taskId);
    if (timer !== undefined) {
      clearTimeout(timer);
      searchTimers.delete(taskId);
    }
  }

  /**
   * Starts the bounded wait for a search-phase completion message. Without it
   * a closed/navigated search tab that never reports would leave the task
   * running forever.
   */
  function startSearchTimer(taskId: string): void {
    clearSearchTimer(taskId);
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }
    const timer = setTimeout(() => {
      searchTimers.delete(taskId);
      const current = store.get(taskId);
      if (current === undefined || isSocialTaskTerminal(current.status)) {
        return;
      }
      const searchTarget = current.task.target.kind === 'search';
      if (searchTarget ? current.searchComplete : phasesComplete.has(taskId)) {
        return;
      }
      const detailPhase = primaryPhaseKinds.get(taskId) === 'detail';
      const errorCode = detailPhase ? 'DETAIL_TIMEOUT' : 'SEARCH_TIMEOUT';
      const message = detailPhase
        ? `detail capture did not complete within ${searchTimeoutMs}ms`
        : `search phase did not complete within ${searchTimeoutMs}ms`;
      store.addWarning(taskId, message);
      recordError(taskId, errorCode, message);
      void finalize(taskId, 'partial', { errorCode, message });
    }, searchTimeoutMs);
    searchTimers.set(taskId, timer);
  }

  function rememberSeen(
    map: Map<string, string[]>,
    taskId: string,
    keys: readonly string[],
    maximum: number,
  ): void {
    const existing = map.get(taskId) ?? [];
    const seen = new Set(existing);
    for (const key of keys) {
      if (key.length === 0) {
        continue;
      }
      seen.add(key);
    }
    map.set(taskId, [...seen].slice(-maximum));
  }

  function addOwnedTab(taskId: string, tabId: number): void {
    const tabIds = ownedTabs.get(taskId) ?? new Set<number>();
    tabIds.add(tabId);
    ownedTabs.set(taskId, tabIds);
  }

  function removeOwnedTab(taskId: string, tabId: number): void {
    const tabIds = ownedTabs.get(taskId);
    if (tabIds === undefined) {
      return;
    }
    tabIds.delete(tabId);
    if (tabIds.size === 0) {
      ownedTabs.delete(taskId);
    }
  }

  async function closeOwnedTabs(taskId: string): Promise<void> {
    const tabIds = [...(ownedTabs.get(taskId) ?? [])];
    ownedTabs.delete(taskId);
    await Promise.all(
      tabIds.map(async (tabId) => {
        try {
          await tabs.closeTaskTab(tabId);
        } catch {
          // The user may have closed the tab first.
        }
      }),
    );
  }

  function settleDetail(taskId: string, outcome: DetailOutcome): void {
    const resolve = detailWaiters.get(taskId);
    if (resolve === undefined) {
      return;
    }
    detailWaiters.delete(taskId);
    resolve(outcome);
  }

  /**
   * Waits for one detail page, bounded by `detailTimeoutMs`.
   *
   * The timer is cleared by whichever of completion/cancel/timeout happens
   * first, so a page that never reports completion cannot leave its tab open
   * or the task running forever.
   */
  function waitForDetail(taskId: string): Promise<DetailOutcome> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (outcome: DetailOutcome): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        detailWaiters.delete(taskId);
        resolve(outcome);
      };

      timer = setTimeout(() => finish({ status: 'timed-out' }), detailTimeoutMs);
      detailWaiters.set(taskId, finish);
    });
  }

  function hasPendingAcks(taskId: string): boolean {
    for (const pending of pendingAcks.values()) {
      if (pending.taskId === taskId) {
        return true;
      }
    }
    return false;
  }

  function emitStatus(state: SocialTaskState): void {
    let status: SocialCaptureStatus;
    try {
      status = wireStatus(state);
    } catch (error) {
      console.error('[social-task-dispatcher] could not build a status envelope', error);
      return;
    }
    try {
      options.sendEnvelope(socialStatusEnvelope(status));
    } catch (error) {
      console.error('[social-task-dispatcher] status envelope failed', error);
    }
  }

  function recordError(taskId: string, code: string, message: string): void {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }
    store.addError(taskId, { code, message });
  }

  async function finalize(
    taskId: string,
    status: 'completed' | 'partial' | 'failed' | 'cancelled',
    patch: {
      errorCode?: string;
      message?: string;
      warning?: string;
    } = {},
  ): Promise<void> {
    clearSearchTimer(taskId);
    primaryTabs.delete(taskId);
    primaryPhaseKinds.delete(taskId);
    activeDetailTabs.delete(taskId);
    seenPostKeys.delete(taskId);
    seenCommentKeys.delete(taskId);
    if (patch.warning !== undefined) {
      store.addWarning(taskId, patch.warning);
    }
    const mutation = store.finish(taskId, status, {
      ...(patch.errorCode === undefined ? {} : { errorCode: patch.errorCode }),
      ...(patch.message === undefined ? {} : { message: patch.message }),
    });
    if (!mutation.changed || mutation.state === undefined) {
      return;
    }

    settleDetail(taskId, { status: 'cancelled' });
    doneMarkers.delete(taskId);
    phasesComplete.delete(taskId);
    pendingAcks.forEach((pending, batchId) => {
      if (pending.taskId === taskId) {
        pendingAcks.delete(batchId);
        clearAckTimer(pending);
      }
    });
    emitStatus(mutation.state);
    await closeOwnedTabs(taskId);
  }

  function clearAckTimer(pending: PendingAck): void {
    if (pending.timer === undefined) {
      return;
    }
    clearTimeout(pending.timer);
    pending.timer = undefined;
  }

  function scheduleAckTimer(pending: PendingAck, delayMs: number): void {
    clearAckTimer(pending);
    const boundedDelay = Math.max(1, Math.round(delayMs));
    pending.deadlineMs = nowMs() + boundedDelay;
    pending.timer = setTimeout(() => expirePendingAck(pending.batchId), boundedDelay);
  }

  /**
   * Releases the completion gate for one lost acknowledgement.
   *
   * The timer is the only bounded path when no further content message or
   * status read arrives; `maybeFinalize` then ends the task as partial/failed
   * and closes its tabs instead of leaving it running forever.
   */
  function expirePendingAck(batchId: string): void {
    const pending = pendingAcks.get(batchId);
    if (pending === undefined) {
      return;
    }

    pendingAcks.delete(batchId);
    clearAckTimer(pending);
    const warning = `batch ${batchId} was not acknowledged within ${ackTimeoutMs}ms`;
    store.addWarning(pending.taskId, warning);
    // A timeout is not a successful acknowledgement: record it so a task
    // cannot finish as `completed` after losing a batch.
    recordError(pending.taskId, 'ACK_TIMEOUT', warning);
    if (doneMarkers.get(pending.taskId) === batchId) {
      doneMarkers.delete(pending.taskId);
      void finalize(pending.taskId, 'failed', {
        errorCode: 'ACK_TIMEOUT',
        message: warning,
      });
      return;
    }
    void maybeFinalize(pending.taskId);
  }

  function sweepExpiredAcks(taskId?: string, finalizeTimedOut = true): void {
    const current = nowMs();
    const timedOutTasks = new Set<string>();
    for (const [batchId, pending] of pendingAcks) {
      if (taskId !== undefined && pending.taskId !== taskId) {
        continue;
      }
      if (pending.deadlineMs > current) {
        continue;
      }
      pendingAcks.delete(batchId);
      clearAckTimer(pending);
      const warning = `batch ${batchId} was not acknowledged within ${ackTimeoutMs}ms`;
      store.addWarning(pending.taskId, warning);
      recordError(pending.taskId, 'ACK_TIMEOUT', warning);
      if (doneMarkers.get(pending.taskId) === batchId) {
        doneMarkers.delete(pending.taskId);
        void finalize(pending.taskId, 'failed', {
          errorCode: 'ACK_TIMEOUT',
          message: warning,
        });
        continue;
      }
      timedOutTasks.add(pending.taskId);
    }

    if (finalizeTimedOut) {
      for (const timedOutTaskId of timedOutTasks) {
        void maybeFinalize(timedOutTaskId);
      }
    }
  }

  function pendingAcksForTask(taskId: string): number {
    let count = 0;
    for (const pending of pendingAcks.values()) {
      if (pending.taskId === taskId) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Registers a forwarded batch and arms its bounded ack timer.
   *
   * Capacity failures reject the incoming task instead of evicting another
   * task's entry, so no task can lose its gate without its own acknowledgement.
   */
  function registerPendingAck(taskId: string, payload: SocialCaptureBatchPayload): boolean {
    const existing = pendingAcks.get(payload.batchId);
    if (existing !== undefined) {
      return existing.taskId === taskId;
    }
    if (pendingAcksForTask(taskId) >= maxPendingAcksPerTask || pendingAcks.size >= maxPendingAcks) {
      const warning = `pending ack queue is full; batch ${payload.batchId} was not forwarded`;
      store.addWarning(taskId, warning);
      recordError(taskId, 'ACK_QUEUE_FULL', warning);
      return false;
    }

    const pending: PendingAck = {
      batchId: payload.batchId,
      taskId,
      payload,
      attempts: 1,
      deadlineMs: nowMs() + ackTimeoutMs,
      timer: undefined,
    };
    pendingAcks.set(payload.batchId, pending);
    scheduleAckTimer(pending, ackTimeoutMs);
    return true;
  }

  function removePendingAck(batchId: string): PendingAck | undefined {
    const pending = pendingAcks.get(batchId);
    if (pending === undefined) {
      return undefined;
    }
    pendingAcks.delete(batchId);
    clearAckTimer(pending);
    return pending;
  }

  async function performAckRetry(batchId: string, delayMs: number): Promise<void> {
    await sleep(delayMs);
    const pending = pendingAcks.get(batchId);
    if (pending === undefined) {
      return;
    }
    const state = store.get(pending.taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      removePendingAck(batchId);
      return;
    }

    // The retry slept after the previous deadline was extended; arm a fresh
    // ack window before sending the duplicate batch.
    scheduleAckTimer(pending, ackTimeoutMs);
    try {
      options.sendEnvelope(socialBatchEnvelope(pending.payload));
    } catch (error) {
      removePendingAck(batchId);
      recordError(
        pending.taskId,
        'WIRE_SEND_FAILED',
        `could not resend batch ${batchId}: ${errorMessageOf(error)}`,
      );
      await maybeFinalize(pending.taskId);
    }
  }

  function handleAck(ack: SocialCaptureAck): void {
    const parsed = SocialCaptureAckSchema.safeParse(ack);
    if (!parsed.success) {
      return;
    }
    sweepExpiredAcks();

    const pending = pendingAcks.get(parsed.data.batchId);
    if (pending === undefined) {
      // A duplicate or late acknowledgement is harmless.
      return;
    }
    const state = store.get(pending.taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      removePendingAck(parsed.data.batchId);
      return;
    }

    if (parsed.data.status === 'accepted') {
      removePendingAck(parsed.data.batchId);
      if (doneMarkers.get(pending.taskId) === parsed.data.batchId) {
        // The dispatcher-owned done marker was accepted: now the terminal
        // status may be emitted and the task finalized.
        doneMarkers.delete(pending.taskId);
        store.markDone(pending.taskId);
        void finalizeOutcome(pending.taskId);
        return;
      }
      // Completion is gated on every forwarded data batch being acknowledged.
      void maybeFinalize(pending.taskId);
      return;
    }

    if (parsed.data.retryable && pending.attempts < maxAckAttempts) {
      pending.attempts += 1;
      const retryNumber = Math.max(0, pending.attempts - 2);
      const retryDelay = ackRetryDelayMs * 2 ** retryNumber;
      // Extend the deadline before sleeping so a concurrent sweep cannot time
      // out a batch that is already scheduled for its bounded retry.
      scheduleAckTimer(pending, retryDelay + ackTimeoutMs);
      void performAckRetry(parsed.data.batchId, retryDelay);
      return;
    }

    removePendingAck(parsed.data.batchId);
    const code =
      parsed.data.errorCode === undefined
        ? 'ACK_REJECTED'
        : stableContentErrorCode(parsed.data.errorCode).code;
    const message = boundedString(
      parsed.data.message ?? `the desktop rejected batch ${parsed.data.batchId}`,
      500,
    );
    // A permanently rejected batch may be missing from the desktop; the task
    // fails with its stable code but keeps the counts from accepted batches.
    void finalize(pending.taskId, 'failed', { errorCode: code, message });
  }

  function isPlatformUrl(platform: SocialPlatform, rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        return false;
      }
      return registry.forUrl(url)?.platform === platform;
    } catch {
      return false;
    }
  }

  function readWarnings(payload: Record<string, unknown>): string[] {
    const values = payload['warnings'];
    if (!Array.isArray(values)) {
      return [];
    }
    return values
      .filter((value): value is string => typeof value === 'string' && value.length > 0)
      .slice(0, 50)
      .map((value) => boundedString(value, 500));
  }

  function readDetailUrls(payload: Record<string, unknown>, platform: SocialPlatform): string[] {
    const values = payload['postUrls'] ?? payload['urls'];
    if (!Array.isArray(values)) {
      return [];
    }
    const urls: string[] = [];
    for (const value of values) {
      if (typeof value === 'string' && isPlatformUrl(platform, value)) {
        urls.push(value);
      }
    }
    return urls;
  }

  /**
   * Sends the single dispatcher-owned done marker once every content phase is
   * complete and no data batch is awaiting its ack.
   *
   * The content script deliberately never sends `done: true` in task mode, so
   * the desktop run cannot finalize before detail/comment batches arrive.
   */
  function sendDoneMarker(taskId: string): void {
    const state = store.get(taskId);
    if (
      state === undefined ||
      isSocialTaskTerminal(state.status) ||
      doneMarkers.has(taskId) ||
      pendingAcksForTask(taskId) > 0
    ) {
      return;
    }

    const payload: SocialCaptureBatchPayload = {
      batchId: `social-batch:done:${newId()}`,
      taskId,
      platform: state.platform,
      mode: 'task',
      batchIndex: Math.max(0, state.progress.pages),
      records: [],
      comments: [],
      done: true,
      warnings: state.warnings.slice(0, SOCIAL_CAPTURE_BATCH_MAX_WARNINGS),
      capturedAt: now(),
      progress: {
        posts: state.progress.posts,
        comments: state.progress.comments,
        pages: state.progress.pages,
      },
    };

    const parsed = SocialCaptureBatchPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      void finalize(taskId, 'failed', {
        errorCode: 'INTERNAL_ERROR',
        message: 'could not build the task done marker',
      });
      return;
    }

    if (!registerPendingAck(taskId, parsed.data)) {
      void finalize(taskId, 'failed', {
        errorCode: 'ACK_QUEUE_FULL',
        message: 'pending ack queue is full; the done marker was not forwarded',
      });
      return;
    }

    doneMarkers.set(taskId, parsed.data.batchId);
    try {
      options.sendEnvelope(socialBatchEnvelope(parsed.data));
    } catch (error) {
      removePendingAck(parsed.data.batchId);
      doneMarkers.delete(taskId);
      recordError(
        taskId,
        'WIRE_SEND_FAILED',
        `could not forward the done marker: ${errorMessageOf(error)}`,
      );
      void finalize(taskId, 'failed', {
        errorCode: 'WIRE_SEND_FAILED',
        message: `could not forward the done marker: ${errorMessageOf(error)}`,
      });
    }
  }

  /**
   * Decides the terminal status only after the dispatcher-owned done marker was
   * acknowledged; a completed status is never emitted before that point.
   */
  async function finalizeOutcome(taskId: string): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }

    const rows = state.progress.posts + state.progress.comments;
    if (rows === 0) {
      await finalize(taskId, 'failed', {
        errorCode: 'NO_DATA_CAPTURED',
        message: 'capture finished without posts or comments',
      });
      return;
    }
    if (state.errors.length > 0) {
      await finalize(taskId, 'partial', {
        errorCode: 'PARTIAL_CAPTURE',
        message: `partial capture: ${state.errors.length} error${state.errors.length === 1 ? '' : 's'}`,
      });
      return;
    }

    await finalize(taskId, 'completed');
  }

  async function maybeFinalize(taskId: string): Promise<void> {
    sweepExpiredAcks(taskId, false);
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }

    if (hasPendingAcks(taskId) || doneMarkers.has(taskId)) {
      // The done marker is sent only after every forwarded data batch cleared
      // its acknowledgement, and only once.
      return;
    }

    if (!phasesComplete.has(taskId)) {
      return;
    }

    if (requiresDetailNavigation(state.task, registry)) {
      if (!state.searchComplete) {
        return;
      }
      if (state.progress.details < state.detailsPlanned) {
        return;
      }
    }

    sendDoneMarker(taskId);
  }

  async function paceDetailNavigation(): Promise<void> {
    const jitter =
      SOCIAL_TASK_DETAIL_PACE_MIN_MS +
      random() * (SOCIAL_TASK_DETAIL_PACE_MAX_MS - SOCIAL_TASK_DETAIL_PACE_MIN_MS);
    await sleep(Math.round(jitter));
  }

  async function runDetailLoop(taskId: string, urls: readonly string[]): Promise<void> {
    if (detailLoops.has(taskId)) {
      return;
    }
    detailLoops.add(taskId);

    try {
      for (const url of urls) {
        const before = store.get(taskId);
        if (before === undefined || isSocialTaskTerminal(before.status)) {
          return;
        }

        await paceDetailNavigation();
        const current = store.get(taskId);
        if (current === undefined || isSocialTaskTerminal(current.status)) {
          return;
        }

        let tabId: number | undefined;
        try {
          // Detail pages are opened in the foreground: hidden tabs are a
          // fingerprinting/throttling signal and may capture nothing.
          tabId = await tabs.openTaskTab(url, { active: true });
          addOwnedTab(taskId, tabId);
          activeDetailTabs.set(taskId, tabId);
          if (store.get(taskId) === undefined || isSocialTaskTerminal(store.get(taskId)!.status)) {
            return;
          }

          await tabs.waitForContentReady(tabId);
          if (store.get(taskId) === undefined || isSocialTaskTerminal(store.get(taskId)!.status)) {
            return;
          }

          // The user may close the tab while readiness is polling; never arm a
          // dead tab or wait a full detail timeout for it.
          if (!(await tabExists(tabId))) {
            store.addWarning(
              taskId,
              `detail tab ${tabId} disappeared before arming; skipped ${url}`,
            );
            continue;
          }

          // Register before sending the arm message: a synchronous fake or a
          // fast content script may report completion before `send` resolves.
          // The send is not awaited: a hung content-script send must not defeat
          // the detail timeout or keep the tab open.
          const armTabId = tabId;
          if (armTabId === undefined) {
            return;
          }
          const completion = waitForDetail(taskId);
          let sendError: unknown;
          let resolveSendFailure: (() => void) | undefined;
          const sendFailure = new Promise<{ status: 'send-failed' }>((resolve) => {
            resolveSendFailure = () => resolve({ status: 'send-failed' });
          });
          const latest = store.get(taskId);
          if (latest === undefined || isSocialTaskTerminal(latest.status)) {
            settleDetail(taskId, { status: 'cancelled' });
            return;
          }
          const baseCaps = armCaps(latest.task);
          const remaining = {
            // Detail enrichment is capped by maxDetailPosts, not by the search
            // item budget: the focal post was already counted once and its
            // detail observation must still reach the daemon.
            posts: baseCaps.maxItems,
            comments: Math.max(0, baseCaps.maxComments - latest.progress.comments),
          };
          void Promise.resolve()
            .then(() =>
              sendToTab(
                armTabId,
                armRequest(
                  latest.task,
                  detailDepth(latest.task),
                  remaining,
                  {
                    postIds: seenPostKeys.get(taskId) ?? [],
                    commentIds: seenCommentKeys.get(taskId) ?? [],
                  },
                  'detail',
                ),
              ),
            )
            .then(
              () => undefined,
              (error) => {
                sendError = error;
                resolveSendFailure?.();
              },
            );

          const outcome = await Promise.race([completion, sendFailure]);
          if (outcome.status === 'send-failed') {
            throw sendError ?? new Error('could not send the detail arm message');
          }
          if (outcome.status === 'fatal' || outcome.status === 'cancelled') {
            return;
          }
          if (outcome.status === 'timed-out') {
            const warning = `detail capture for ${url} timed out after ${detailTimeoutMs}ms`;
            store.addWarning(taskId, warning);
            recordError(taskId, 'DETAIL_TIMEOUT', warning);
          }
        } catch (error) {
          const state = store.get(taskId);
          if (state === undefined || isSocialTaskTerminal(state.status)) {
            return;
          }
          recordError(
            taskId,
            errorCodeOf(error) ?? 'DETAIL_NAVIGATION_FAILED',
            `detail navigation failed for ${url}: ${errorMessageOf(error)}`,
          );
        } finally {
          settleDetail(taskId, { status: 'cancelled' });
          if (activeDetailTabs.get(taskId) === tabId) {
            activeDetailTabs.delete(taskId);
          }
          if (tabId !== undefined) {
            removeOwnedTab(taskId, tabId);
            try {
              await tabs.closeTaskTab(tabId);
            } catch {
              // The user may have closed the tab first.
            }
          }
          store.recordDetail(taskId);
        }
      }
    } finally {
      detailLoops.delete(taskId);
    }
  }

  async function beginDetailNavigation(taskId: string): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }
    if (!requiresDetailNavigation(state.task, registry)) {
      phasesComplete.add(taskId);
      await maybeFinalize(taskId);
      return;
    }
    if (detailLoops.has(taskId)) {
      return;
    }

    const cap = Math.min(
      state.task.maxDetailPosts ?? SOCIAL_TASK_DEFAULT_CAPS.maxDetailPosts,
      SOCIAL_TASK_MAX_DETAIL_POSTS,
    );
    const urls = state.detailUrls.slice(0, Math.max(0, cap));
    store.planDetails(taskId, urls.length);

    if (urls.length === 0) {
      store.addWarning(
        taskId,
        'search completion reported without post URLs; detail navigation skipped',
      );
      phasesComplete.add(taskId);
      await maybeFinalize(taskId);
      return;
    }

    await runDetailLoop(taskId, urls);
    phasesComplete.add(taskId);
    await maybeFinalize(taskId);
  }

  async function handleBatchMessage(taskId: string, payload: unknown): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }

    const candidate =
      isRecord(payload) && payload['taskId'] === undefined && payload['sessionId'] === undefined
        ? { ...payload, taskId }
        : payload;
    const parsed = SocialCaptureBatchPayloadSchema.safeParse(candidate);
    if (!parsed.success) {
      recordError(
        taskId,
        'INVALID_BATCH',
        `content batch rejected: ${issueMessages(parsed.error.issues).slice(0, 3).join('; ')}`,
      );
      return;
    }

    const batch = parsed.data;
    if (batch.mode !== 'task' || batch.taskId !== taskId) {
      recordError(
        taskId,
        'CONTENT_TASK_MISMATCH',
        `content batch belongs to ${batch.taskId ?? batch.sessionId}`,
      );
      return;
    }
    if (batch.platform !== state.platform) {
      recordError(
        taskId,
        'PLATFORM_MISMATCH',
        `content batch platform ${batch.platform} does not match task platform ${state.platform}`,
      );
      return;
    }
    if (doneMarkers.has(taskId)) {
      recordError(
        taskId,
        'BATCH_AFTER_DONE',
        `content batch ${batch.batchId} arrived after the task done marker`,
      );
      return;
    }

    // Only search-phase records define detail navigation. Batches that arrive
    // after `search-complete` are detail pages for posts already known.
    const postUrls = state.searchComplete
      ? []
      : batch.records
          .map((record) => record.url)
          .filter((url) => isPlatformUrl(state.platform, url));
    const mutation = store.recordBatch(taskId, {
      batchId: batch.batchId,
      batchIndex: batch.batchIndex,
      records: batch.records.length,
      comments: batch.comments?.length ?? 0,
      // Content task batches never own completion; the dispatcher emits the
      // single done marker after every phase has finished.
      done: false,
      warnings: batch.warnings,
      postUrls,
    });
    if (!mutation.added) {
      // Content may resend an unacknowledged batch; the desktop deduplicates by
      // batch id, and the extension must not count it twice.
      return;
    }

    // The dispatcher owns task completion: never forward a content-provided
    // done flag, even from an older content script.
    rememberSeen(
      seenPostKeys,
      taskId,
      batch.records.map((record) => `${record.platform}:${record.externalId}`),
      SOCIAL_CAPTURE_BATCH_MAX_RECORDS,
    );
    rememberSeen(
      seenCommentKeys,
      taskId,
      (batch.comments ?? []).map((comment) => `${comment.platform}:${comment.externalId}`),
      SOCIAL_CAPTURE_BATCH_MAX_COMMENTS,
    );

    const forwarded = batch.done ? { ...batch, done: false } : batch;

    // Register before sending: an injected sendEnvelope may deliver the ack
    // synchronously, and the pending entry must already exist for it.
    if (!registerPendingAck(taskId, forwarded)) {
      await finalize(taskId, 'failed', {
        errorCode: 'ACK_QUEUE_FULL',
        message: `pending ack queue is full; batch ${batch.batchId} was not forwarded`,
      });
      return;
    }

    try {
      options.sendEnvelope(socialBatchEnvelope(forwarded));
    } catch (error) {
      removePendingAck(batch.batchId);
      recordError(
        taskId,
        'WIRE_SEND_FAILED',
        `could not forward batch ${batch.batchId}: ${errorMessageOf(error)}`,
      );
    }

    await maybeFinalize(taskId);
  }

  async function handleStatusMessage(taskId: string, payload: unknown): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }

    const candidate =
      isRecord(payload) && payload['taskId'] === undefined ? { ...payload, taskId } : payload;
    const parsed = SocialCaptureStatusSchema.safeParse(candidate);
    if (!parsed.success) {
      recordError(
        taskId,
        'INVALID_STATUS',
        `content status rejected: ${issueMessages(parsed.error.issues).slice(0, 3).join('; ')}`,
      );
      return;
    }
    const status = parsed.data;
    if (status.taskId !== taskId) {
      recordError(taskId, 'CONTENT_TASK_MISMATCH', `content status belongs to ${status.taskId}`);
      return;
    }

    if (status.progress !== undefined) {
      store.mergeProgress(taskId, status.progress);
    }

    if (status.status === 'accepted' || status.status === 'running') {
      try {
        options.sendEnvelope(socialStatusEnvelope(status));
      } catch (error) {
        recordError(
          taskId,
          'WIRE_SEND_FAILED',
          `could not forward status: ${errorMessageOf(error)}`,
        );
      }
      return;
    }

    if (status.status === 'completed') {
      // The content status only marks the phases complete; the dispatcher still
      // sends (and waits for) the single task done marker.
      clearSearchTimer(taskId);
      phasesComplete.add(taskId);
      const current = store.get(taskId);
      if (
        current !== undefined &&
        requiresDetailNavigation(current.task, registry) &&
        !current.searchComplete &&
        !detailLoops.has(taskId)
      ) {
        // The content script declared completion before a search-complete
        // marker. Trust the terminal status but record why no detail pages ran.
        store.addWarning(
          taskId,
          'content reported completion before search completion; detail navigation skipped',
        );
        store.markSearchComplete(taskId);
        store.planDetails(taskId, 0);
      }
      await maybeFinalize(taskId);
      return;
    }

    if (status.status === 'cancelled') {
      await finalize(taskId, 'cancelled', {
        message: boundedString(status.message ?? 'capture was cancelled', 500),
      });
      return;
    }

    const normalized = stableContentErrorCode(status.errorCode);
    await finalize(taskId, 'failed', {
      errorCode: normalized.code,
      message: boundedString(status.message ?? 'the content script reported a failure', 500),
    });
  }

  async function handleSearchComplete(taskId: string, payload: unknown): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }
    if (state.searchComplete) {
      return;
    }
    if (isRecord(payload) && payload['taskId'] !== undefined && payload['taskId'] !== taskId) {
      recordError(taskId, 'CONTENT_TASK_MISMATCH', 'search-complete belongs to another task');
      return;
    }
    clearSearchTimer(taskId);
    if (isRecord(payload)) {
      for (const warning of readWarnings(payload)) {
        store.addWarning(taskId, warning);
      }
    }

    const urls = isRecord(payload) ? readDetailUrls(payload, state.platform) : [];
    if (urls.length > 0) {
      store.addDetailUrls(taskId, urls);
    }
    store.markSearchComplete(taskId);
    await beginDetailNavigation(taskId);
  }

  async function handleDetailComplete(
    taskId: string,
    payload: unknown,
    senderTabId?: number,
  ): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }
    if (isRecord(payload) && payload['taskId'] !== undefined && payload['taskId'] !== taskId) {
      recordError(taskId, 'CONTENT_TASK_MISMATCH', 'detail-complete belongs to another task');
      return;
    }
    const activeDetailTab = activeDetailTabs.get(taskId);
    if (
      activeDetailTab !== undefined &&
      senderTabId !== undefined &&
      activeDetailTab !== senderTabId
    ) {
      store.addWarning(
        taskId,
        `ignored detail-complete from tab ${senderTabId}; the active detail tab is ${activeDetailTab}`,
      );
      return;
    }
    // A detail-complete from a search-target page before search-complete must
    // not clear the only phase timer; expiry will finalize partial.
    if (state.task.target.kind !== 'search' || state.searchComplete) {
      clearSearchTimer(taskId);
    }
    if (isRecord(payload)) {
      for (const warning of readWarnings(payload)) {
        store.addWarning(taskId, warning);
      }
    }

    const errorCode = isRecord(payload) ? readString(payload, 'errorCode') : undefined;
    const message = isRecord(payload) ? readString(payload, 'message') : undefined;
    const failed = isRecord(payload) && payload['ok'] === false;

    if (errorCode !== undefined && isFatalCode(errorCode)) {
      const normalized = stableContentErrorCode(errorCode);
      settleDetail(taskId, {
        status: 'fatal',
        errorCode: normalized.code,
        message: message ?? 'detail capture stopped by the platform',
      });
      await finalize(taskId, 'failed', {
        errorCode: normalized.code,
        message: boundedString(message ?? 'detail capture stopped by the platform', 500),
      });
      return;
    }

    if (failed || errorCode !== undefined) {
      const normalized = stableContentErrorCode(errorCode);
      const text = message ?? `detail page finished with ${normalized.code}`;
      recordError(taskId, normalized.code, text);
      settleDetail(taskId, {
        status: 'failed',
        errorCode: normalized.code,
        message: text,
      });
      phasesComplete.add(taskId);
      await maybeFinalize(taskId);
      return;
    }

    settleDetail(taskId, { status: 'completed' });
    phasesComplete.add(taskId);
    await maybeFinalize(taskId);
  }

  function handleTabClosed(tabId: number): void {
    let taskId: string | undefined;
    for (const [candidate, tabIds] of ownedTabs) {
      if (tabIds.has(tabId)) {
        taskId = candidate;
        break;
      }
    }
    if (taskId === undefined) {
      return;
    }
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }

    removeOwnedTab(taskId, tabId);
    const primary = primaryTabs.get(taskId) === tabId;
    const waitingForSearch = state.task.target.kind === 'search' && !state.searchComplete;
    const waitingForUrlCapture = state.task.target.kind === 'url' && !phasesComplete.has(taskId);
    if (primary && (waitingForSearch || waitingForUrlCapture)) {
      primaryTabs.delete(taskId);
      clearSearchTimer(taskId);
      const message = 'the capture tab was closed before the phase completed';
      store.addWarning(taskId, message);
      recordError(taskId, 'SEARCH_TAB_CLOSED', message);
      void finalize(taskId, 'partial', {
        errorCode: 'SEARCH_TAB_CLOSED',
        message,
      });
      return;
    }

    // Only the tab that is actually awaiting detail completion may settle the
    // waiter. Closing the primary search tab after search-complete must not
    // abort a detail capture running in another owned tab.
    if (detailWaiters.has(taskId) && activeDetailTabs.get(taskId) === tabId) {
      activeDetailTabs.delete(taskId);
      const message = 'the detail tab was closed before capture completed';
      recordError(taskId, 'DETAIL_TAB_CLOSED', message);
      settleDetail(taskId, {
        status: 'failed',
        errorCode: 'DETAIL_TAB_CLOSED',
        message,
      });
    }
  }

  async function handleContentMessage(
    taskId: string,
    message: unknown,
    senderTabId?: number,
  ): Promise<void> {
    if (!isRecord(message)) {
      recordError(taskId, 'INVALID_CONTENT_MESSAGE', 'content message is not an object');
      return;
    }

    sweepExpiredAcks(taskId);
    const type = message['type'];
    if (type === SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE) {
      await handleBatchMessage(taskId, contentPayload(message));
      return;
    }
    if (type === SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE) {
      await handleStatusMessage(taskId, contentPayload(message));
      return;
    }
    if (type === SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE) {
      await handleSearchComplete(taskId, contentPayload(message));
      return;
    }
    if (type === SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE) {
      await handleDetailComplete(taskId, contentPayload(message), senderTabId);
      return;
    }
    // `social.capture.ready` and future page-local messages are not task
    // state; TabManager owns readiness, so an unknown type is ignored.
  }

  /** Forwards a bare batch payload using the task id it carries. */
  async function handleBatchFromContent(payload: unknown): Promise<void> {
    const taskId = isRecord(payload) ? readString(payload, 'taskId') : undefined;
    if (taskId === undefined) {
      return;
    }
    await handleBatchMessage(taskId, payload);
  }

  async function accept(task: SocialCaptureTask): Promise<void> {
    const parsed = SocialCaptureTaskSchema.safeParse(task);
    if (!parsed.success) {
      throw new AppError(
        'INVALID_INPUT',
        `invalid social capture task: ${issueMessages(parsed.error.issues).slice(0, 3).join('; ')}`,
      );
    }
    const accepted = parsed.data;

    const existing = store.get(accepted.taskId);
    if (existing !== undefined) {
      // Duplicate deliveries never restart a task, including a terminal one.
      return;
    }
    if (runningAccepts.has(accepted.taskId)) {
      return;
    }
    runningAccepts.add(accepted.taskId);

    try {
      try {
        store.create(accepted);
      } catch (error) {
        if (error instanceof SocialTaskCapacityError) {
          throw new AppError('RATE_LIMITED', error.message, { retryable: true });
        }
        throw error;
      }
      const created = store.get(accepted.taskId);
      if (created !== undefined) {
        emitStatus(created);
      }

      const target = resolveTargetUrl(accepted);
      if (!target.ok) {
        await finalize(accepted.taskId, 'failed', {
          errorCode: target.errorCode,
          message: target.message,
        });
        return;
      }

      const running = store.transition(accepted.taskId, 'running');
      if (running.state !== undefined && running.changed) {
        emitStatus(running.state);
      }

      let tabId: number;
      try {
        tabId = await tabs.openTaskTab(target.url, { active: true });
      } catch (error) {
        if (
          !store.get(accepted.taskId) ||
          isSocialTaskTerminal(store.get(accepted.taskId)!.status)
        ) {
          return;
        }
        await finalize(accepted.taskId, 'failed', {
          errorCode: errorCodeOf(error) ?? 'NAVIGATION_FAILED',
          message: `could not open ${target.url}: ${errorMessageOf(error)}`,
        });
        return;
      }
      addOwnedTab(accepted.taskId, tabId);

      const afterOpen = store.get(accepted.taskId);
      if (afterOpen === undefined || isSocialTaskTerminal(afterOpen.status)) {
        await closeOwnedTabs(accepted.taskId);
        return;
      }

      try {
        await tabs.waitForContentReady(tabId);
      } catch (error) {
        const afterReady = store.get(accepted.taskId);
        if (afterReady === undefined || isSocialTaskTerminal(afterReady.status)) {
          return;
        }
        await finalize(accepted.taskId, 'failed', {
          errorCode: errorCodeOf(error) ?? 'CONTENT_NOT_READY',
          message: `content script did not become ready: ${errorMessageOf(error)}`,
        });
        return;
      }

      const afterReady = store.get(accepted.taskId);
      if (afterReady === undefined || isSocialTaskTerminal(afterReady.status)) {
        return;
      }

      let armResponse: unknown;
      try {
        armResponse = await sendToTab(
          tabId,
          armRequest(
            accepted,
            accepted.depth,
            undefined,
            undefined,
            accepted.target.kind === 'search' ? 'search' : undefined,
          ),
        );
      } catch (error) {
        if (
          !store.get(accepted.taskId) ||
          isSocialTaskTerminal(store.get(accepted.taskId)!.status)
        ) {
          return;
        }
        await finalize(accepted.taskId, 'failed', {
          errorCode: errorCodeOf(error) ?? 'ARM_FAILED',
          message: `could not arm the content script: ${errorMessageOf(error)}`,
        });
        return;
      }

      // Arming can race a cancellation/finalization; never leak primary maps
      // or a timer for a task that already ended.
      const afterArm = store.get(accepted.taskId);
      if (afterArm === undefined || isSocialTaskTerminal(afterArm.status)) {
        return;
      }

      primaryTabs.set(accepted.taskId, tabId);
      // Label the primary timer from the phase we actually armed: search-target
      // tabs always run the search phase, even if the page later redirects.
      const pageKind: 'search' | 'detail' =
        accepted.target.kind === 'search'
          ? 'search'
          : isRecord(armResponse) && armResponse['pageKind'] === 'detail'
            ? 'detail'
            : 'search';
      primaryPhaseKinds.set(accepted.taskId, pageKind);
      // Every target needs a bounded primary phase: search pages wait for
      // search-complete, URL targets wait for detail-complete.
      startSearchTimer(accepted.taskId);
    } finally {
      runningAccepts.delete(accepted.taskId);
    }
  }

  function resolveTargetUrl(
    task: SocialCaptureTask,
  ): { ok: true; url: string } | { ok: false; errorCode: string; message: string } {
    const adapter = registry.get(task.platform);
    if (adapter === undefined) {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED_PLATFORM',
        message: `no adapter is registered for ${task.platform}`,
      };
    }

    const requiredCapabilities = new Set<'search' | 'detail' | 'comments'>();
    if (task.target.kind === 'search') {
      requiredCapabilities.add('search');
      if (task.depth !== 'posts') {
        requiredCapabilities.add('detail');
      }
    } else {
      // An explicit URL may be a search/list page or a detail page; ask the
      // adapter instead of assuming it is always a detail page.
      let pageKind: 'search' | 'detail' | 'unknown' = 'unknown';
      try {
        pageKind = adapter.matchesPage(new URL(task.target.url));
      } catch {
        pageKind = 'unknown';
      }
      requiredCapabilities.add(pageKind === 'search' ? 'search' : 'detail');
    }
    if (task.depth === 'posts_metrics_comments') {
      requiredCapabilities.add('comments');
    }
    const missing = [...requiredCapabilities].filter(
      (capability) => !adapter.capabilities[capability],
    );
    if (adapter.version === UNSUPPORTED_ADAPTER_VERSION || missing.length > 0) {
      const reason =
        adapter.version === UNSUPPORTED_ADAPTER_VERSION
          ? 'is not supported yet'
          : `does not support ${missing.join(', ')} capture`;
      return {
        ok: false,
        errorCode: 'UNSUPPORTED_PLATFORM',
        message: `the ${task.platform} adapter ${reason}`,
      };
    }

    if (task.target.kind === 'url') {
      if (!isPlatformUrl(task.platform, task.target.url)) {
        return {
          ok: false,
          errorCode: 'PLATFORM_URL_MISMATCH',
          message: `${task.target.url} does not belong to ${task.platform}`,
        };
      }
      return { ok: true, url: task.target.url };
    }

    const url = adapter.buildSearchUrl(task.target.query);
    if (url === undefined || url.length === 0) {
      return {
        ok: false,
        errorCode: 'UNSUPPORTED_PLATFORM',
        message: `the ${task.platform} adapter cannot build search URLs yet`,
      };
    }
    if (!isPlatformUrl(task.platform, url)) {
      return {
        ok: false,
        errorCode: 'PLATFORM_URL_MISMATCH',
        message: `the adapter built ${url}, which does not belong to ${task.platform}`,
      };
    }
    return { ok: true, url };
  }

  function status(taskId: string): SocialTaskState | undefined {
    sweepExpiredAcks(taskId);
    // A timed-out ack can be the last thing keeping a done task from
    // finalizing; the timeout is recorded as an error, so this can only end in
    // failed/partial, never a false completed.
    void maybeFinalize(taskId);
    return store.get(taskId);
  }

  async function cancel(taskId: string): Promise<void> {
    const state = store.get(taskId);
    if (state === undefined || isSocialTaskTerminal(state.status)) {
      return;
    }
    await finalize(taskId, 'cancelled', { message: 'capture was cancelled' });
  }

  return {
    accept,
    cancel,
    handleAck,
    handleContentMessage,
    handleBatchFromContent,
    status,
    handleTabClosed,
  };
}
