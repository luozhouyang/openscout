import {
  SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
  SocialCaptureAckSchema,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureSessionRequestSchema,
  SocialCaptureStatusSchema,
  SocialCaptureTaskSchema,
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureSessionRequest,
  type SocialCaptureStatus,
  type SocialPlatform,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';
import { browser, type Browser } from 'wxt/browser';

import { CONTENT_PING_MESSAGE, type TabManager } from '../execution/tab-manager.ts';
import {
  socialAdapterRegistry,
  type SocialAdapterRegistry,
} from '../../runtime/social/adapters/registry.ts';
import { UNSUPPORTED_ADAPTER_VERSION } from '../../runtime/social/adapters/types.ts';
import { SOCIAL_CAPTURE_ARM_MESSAGE, SOCIAL_CAPTURE_READY_MESSAGE } from './bridge.ts';
import {
  createSocialTaskDispatcher,
  SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE,
  SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
  type SocialTaskDispatcher,
} from '../../runtime/social/task-dispatcher.ts';
import { SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE, type SocialArmCaps } from './session-wiring.ts';

/**
 * Background owner for the social capture channel.
 *
 * It keeps three things out of the collection runtime:
 * - the `SocialTaskDispatcher` and its owned task tabs;
 * - content → background batch/status forwarding to the desktop;
 * - the bounded session-tab bookkeeping needed to relay desktop acks back to
 *   the content tab that sent the session batch.
 *
 * Content messages are plain runtime objects (not wire envelopes). Every batch
 * is re-validated here even though the content script validates its own queue.
 */

/** Content message types this owner accepts; everything else is left alone. */
const SOCIAL_CONTENT_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  SOCIAL_CAPTURE_READY_MESSAGE,
  SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE,
  SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
  SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
]);

export interface BackgroundSocialOptions {
  tabs: TabManager;
  /** Sends one extension → desktop envelope (channel client). */
  sendEnvelope: (envelope: MessageEnvelope) => void;
  /** Forwards one session batch through `OutboundMessenger.socialBatch`. */
  sendBatch: (payload: SocialCaptureBatchPayload) => void;
  /** Forwards one session status through `OutboundMessenger.socialStatus`. */
  sendStatus: (status: SocialCaptureStatus) => void;
  /** Injected for tests; defaults to `browser.tabs.sendMessage`. */
  sendToTab?: (tabId: number, message: unknown) => Promise<unknown>;
  /** Injected for tests; otherwise built on `tabs`/`sendEnvelope`. */
  dispatcher?: SocialTaskDispatcher;
  /** Social adapters used to validate hosts and build search URLs. */
  registry?: SocialAdapterRegistry;
  /** Injected for tests; defaults to the active tab of the last focused window. */
  getActiveTab?: () => Promise<{ id?: number; url?: string } | undefined>;
  /**
   * Opens a session search tab when the active tab is not on the platform.
   *
   * Defaults to a plain `browser.tabs.create`, deliberately not
   * `TabManager.openTaskTab`: session tabs are user-assisted, must survive a
   * worker bootstrap that closes orphaned collection tabs, and must never be
   * closed by cancelling an unrelated collection task.
   */
  openSessionTab?: (url: string, active: boolean) => Promise<number | undefined>;
  /** Monotonic clock in milliseconds for the session-binding and request TTLs. */
  clock?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** Injected badge transport; defaults to `browser.action.setBadgeText`. */
  setBadgeText?: (text: string) => Promise<void>;
  setBadgeBackgroundColor?: (color: string) => Promise<void>;
  maxSessionTabs?: number;
  maxBatchBindings?: number;
  sessionBindingTtlMs?: number;
  /** Pending desktop session-request retention. */
  maxSessionRequests?: number;
  sessionRequestTtlMs?: number;
  /** Bounded readiness poll before a session tab is armed. */
  sessionReadyTimeoutMs?: number;
  sessionReadyPollIntervalMs?: number;
  /**
   * Capture gate owned by the popup's platform status list. Disabled
   * platforms never open a task tab or arm a session; an absent predicate
   * preserves the behavior of older callers/tests.
   */
  isPlatformEnabled?: (platform: SocialPlatform) => Promise<boolean>;
}

export interface BackgroundSocial {
  dispatcher: SocialTaskDispatcher;
  /** Handles one content-script runtime message; returns undefined when unrelated. */
  handleRuntimeMessage(message: unknown, sender: Browser.runtime.MessageSender): Promise<unknown>;
  /**
   * Handles `social.capture.task`, `social.capture.cancel`,
   * `social.capture.ack` and `social.capture.session.request`.
   */
  handleEnvelope(envelope: MessageEnvelope): Promise<void>;
  /** Forgets every batch and session binding owned by a closed tab. */
  handleTabClosed(tabId: number): void;
  /** Bounded number of remembered session tabs (tests/diagnostics). */
  sessionTabCount(): number;
  /**
   * Newest live desktop session request, or undefined when none is pending.
   * Reading does not consume it; `startSession` does on success.
   */
  takePendingSessionRequest(): SocialCaptureSessionRequest | undefined;
  /** Bounded number of live pending session requests. */
  pendingSessionRequestCount(): number;
  /**
   * Arms the session for a pending request: the active tab when it already
   * matches the platform, otherwise a newly opened search URL tab.
   */
  startSession(requestId: string): Promise<SessionStartResult>;
}

/** Result of one `startSession` attempt. */
export type SessionStartResult =
  | {
      ok: true;
      sessionId: string;
      tabId: number;
      /** True when the extension opened a search tab instead of reusing one. */
      openedTab: boolean;
    }
  | { ok: false; code: string; message: string };

interface PendingSessionRequest {
  request: SocialCaptureSessionRequest;
  receivedAt: number;
}

interface SessionBinding {
  tabId: number;
  updatedAt: number;
}

interface BatchBinding {
  tabId: number;
  mode: 'task' | 'session';
  at: number;
}

const DEFAULT_MAX_SESSION_TABS = 50;
const DEFAULT_MAX_BATCH_BINDINGS = 500;
const DEFAULT_SESSION_BINDING_TTL_MS = 30 * 60 * 1_000;
const DEFAULT_MAX_SESSION_REQUESTS = 20;
const DEFAULT_SESSION_REQUEST_TTL_MS = 10 * 60 * 1_000;
const DEFAULT_SESSION_READY_TIMEOUT_MS = 10_000;
const DEFAULT_SESSION_READY_POLL_INTERVAL_MS = 250;
/** Blue distinguishes an actionable desktop request from reminder badges. */
const SESSION_BADGE_COLOR = '#2563eb';

/** Default caps sent with a user-assisted session arm (§5.3). */
export const SOCIAL_SESSION_DEFAULT_CAPS: SocialArmCaps = Object.freeze({
  maxItems: 100,
  maxPages: 20,
  maxDetailPosts: 10,
  maxCommentsPerPost: 100,
  maxComments: 500,
});

/** Session capture always includes posts, metrics and comments. */
export const SOCIAL_SESSION_DEPTH = 'posts_metrics_comments' as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function contentPayload(message: unknown): unknown {
  if (!isRecord(message)) {
    return message;
  }
  const payload = message['payload'];
  return isRecord(payload) ? payload : message;
}

function payloadTaskId(payload: unknown): string | undefined {
  if (!isRecord(payload)) {
    return undefined;
  }
  const taskId = payload['taskId'];
  return typeof taskId === 'string' && taskId.length > 0 ? taskId : undefined;
}

/** Whether a URL belongs to the platform through the adapter registry. */
function isPlatformUrl(
  registry: SocialAdapterRegistry,
  platform: SocialPlatform,
  rawUrl: string,
): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' && registry.forUrl(url)?.platform === platform;
  } catch {
    return false;
  }
}

/** Caps from the desktop request, bounded by the session defaults. */
export function sessionArmCaps(caps: SocialCaptureSessionRequest['caps']): SocialArmCaps {
  return {
    maxItems: caps?.maxItems ?? SOCIAL_SESSION_DEFAULT_CAPS.maxItems,
    maxPages: caps?.maxPages ?? SOCIAL_SESSION_DEFAULT_CAPS.maxPages,
    maxDetailPosts: SOCIAL_SESSION_DEFAULT_CAPS.maxDetailPosts,
    maxCommentsPerPost: caps?.maxCommentsPerPost ?? SOCIAL_SESSION_DEFAULT_CAPS.maxCommentsPerPost,
    maxComments: caps?.maxComments ?? SOCIAL_SESSION_DEFAULT_CAPS.maxComments,
  };
}

/** One arm message sent after a session request passes every check. */
export function buildSessionArmMessage(
  request: SocialCaptureSessionRequest,
  sessionId: string,
): Record<string, unknown> {
  return {
    type: SOCIAL_CAPTURE_ARM_MESSAGE,
    sessionId,
    mode: 'session',
    query: request.query,
    subject: request.subject,
    depth: SOCIAL_SESSION_DEPTH,
    caps: sessionArmCaps(request.caps),
  };
}

/** Whether the background should hand this runtime message to the owner. */
export function isSocialRuntimeMessage(message: unknown): boolean {
  return (
    isRecord(message) &&
    typeof message['type'] === 'string' &&
    SOCIAL_CONTENT_MESSAGE_TYPES.has(message['type'])
  );
}

/** Bounded insertion: re-inserting moves an entry to the youngest position. */
function remember<K, V>(map: Map<K, V>, key: K, value: V, maximum: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maximum) {
    const oldest = map.keys().next();
    if (oldest.done === true) {
      break;
    }
    map.delete(oldest.value);
  }
}

export function createBackgroundSocial(options: BackgroundSocialOptions): BackgroundSocial {
  const clock = options.clock ?? (() => Date.now());
  const maxSessionTabs = options.maxSessionTabs ?? DEFAULT_MAX_SESSION_TABS;
  const maxBatchBindings = options.maxBatchBindings ?? DEFAULT_MAX_BATCH_BINDINGS;
  const sessionBindingTtlMs = options.sessionBindingTtlMs ?? DEFAULT_SESSION_BINDING_TTL_MS;
  const sendToTab =
    options.sendToTab ??
    ((tabId: number, message: unknown) =>
      browser.tabs.sendMessage(tabId, message) as Promise<unknown>);

  const registry = options.registry ?? socialAdapterRegistry;
  const sleep =
    options.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
      }));
  const isPlatformEnabled = options.isPlatformEnabled ?? (async () => true);
  const maxSessionRequests = Math.max(
    1,
    options.maxSessionRequests ?? DEFAULT_MAX_SESSION_REQUESTS,
  );
  const sessionRequestTtlMs = Math.max(
    0,
    options.sessionRequestTtlMs ?? DEFAULT_SESSION_REQUEST_TTL_MS,
  );
  const sessionReadyTimeoutMs = Math.max(
    1,
    options.sessionReadyTimeoutMs ?? DEFAULT_SESSION_READY_TIMEOUT_MS,
  );
  const sessionReadyPollIntervalMs = Math.max(
    1,
    options.sessionReadyPollIntervalMs ?? DEFAULT_SESSION_READY_POLL_INTERVAL_MS,
  );
  const getActiveTab =
    options.getActiveTab ??
    (async (): Promise<{ id?: number; url?: string } | undefined> => {
      try {
        const [tab] = await browser.tabs.query({ active: true, lastFocusedWindow: true });
        if (tab === undefined) {
          return undefined;
        }
        return {
          ...(tab.id === undefined ? {} : { id: tab.id }),
          ...(tab.url === undefined ? {} : { url: tab.url }),
        };
      } catch {
        return undefined;
      }
    });
  const openSessionTab =
    options.openSessionTab ??
    (async (url: string, active: boolean): Promise<number | undefined> => {
      const tab = await browser.tabs.create({ url, active });
      return tab.id;
    });
  const setBadgeText =
    options.setBadgeText ??
    (async (text: string): Promise<void> => {
      try {
        await browser.action.setBadgeText({ text });
      } catch {
        // A browser without an action badge must not break capture.
      }
    });
  const setBadgeBackgroundColor =
    options.setBadgeBackgroundColor ??
    (async (color: string): Promise<void> => {
      try {
        await browser.action.setBadgeBackgroundColor({ color });
      } catch {
        // Cosmetic only.
      }
    });

  const dispatcher =
    options.dispatcher ??
    createSocialTaskDispatcher({
      tabs: options.tabs,
      sendEnvelope: options.sendEnvelope,
    });

  /** sessionId → last tab that sent a batch for it. */
  const sessionTabs = new Map<string, SessionBinding>();
  /**
   * batchId → tab that must receive the desktop ack. Task and session batches
   * share it: a task tab never gets an envelope ack, so without this relay the
   * content sender would stall after its first batch.
   */
  const batchTabs = new Map<string, BatchBinding>();
  /** requestId → newest desktop session request; bounded and TTL-pruned. */
  const sessionRequests = new Map<string, PendingSessionRequest>();
  /** Bounded to live pending request ids: one arm at a time per request. */
  const startingSessionRequests = new Set<string>();

  function updateSessionBadge(): void {
    const text = sessionRequests.size === 0 ? '' : String(Math.min(99, sessionRequests.size));
    void setBadgeText(text).catch(() => undefined);
    if (text !== '') {
      void setBadgeBackgroundColor(SESSION_BADGE_COLOR).catch(() => undefined);
    }
  }

  /** Returns true when at least one expired request was removed. */
  function pruneExpiredSessionRequests(): boolean {
    let removed = false;
    const current = clock();
    for (const [requestId, entry] of sessionRequests) {
      if (current - entry.receivedAt > sessionRequestTtlMs) {
        sessionRequests.delete(requestId);
        removed = true;
      }
    }
    return removed;
  }

  function liveSessionRequests(): void {
    if (pruneExpiredSessionRequests()) {
      updateSessionBadge();
    }
  }

  function rememberSessionRequest(request: SocialCaptureSessionRequest): void {
    liveSessionRequests();
    remember(
      sessionRequests,
      request.requestId,
      { request, receivedAt: clock() },
      maxSessionRequests,
    );
    updateSessionBadge();
  }

  function takePendingSessionRequest(): SocialCaptureSessionRequest | undefined {
    liveSessionRequests();
    const entries = [...sessionRequests.values()];
    return entries.at(-1)?.request;
  }

  function pendingSessionRequestCount(): number {
    liveSessionRequests();
    return sessionRequests.size;
  }

  function failSession(code: string, message: string): SessionStartResult {
    return { ok: false, code, message };
  }

  /** Active matching tab first, otherwise a fresh search tab. */
  async function resolveSessionTab(
    request: SocialCaptureSessionRequest,
  ): Promise<{ tabId: number; openedTab: boolean } | { code: string; message: string }> {
    const active = await getActiveTab().catch(() => undefined);
    if (
      active?.id !== undefined &&
      active.url !== undefined &&
      isPlatformUrl(registry, request.platform, active.url)
    ) {
      return { tabId: active.id, openedTab: false };
    }

    const adapter = registry.get(request.platform);
    if (adapter === undefined) {
      return {
        code: 'UNSUPPORTED_PLATFORM',
        message: `no adapter is registered for ${request.platform}`,
      };
    }

    let searchUrl: string | undefined;
    try {
      searchUrl = adapter.buildSearchUrl(request.query);
    } catch {
      searchUrl = undefined;
    }
    if (searchUrl === undefined || searchUrl.length === 0) {
      return {
        code: 'SEARCH_URL_UNAVAILABLE',
        message: `${request.platform} cannot build a search URL for "${request.query}"`,
      };
    }
    if (!isPlatformUrl(registry, request.platform, searchUrl)) {
      return {
        code: 'SEARCH_URL_UNAVAILABLE',
        message: `the ${request.platform} adapter built a URL outside its host`,
      };
    }

    try {
      const tabId = await openSessionTab(searchUrl, true);
      if (tabId === undefined) {
        return {
          code: 'NAVIGATION_FAILED',
          message: 'the browser did not return a session tab id',
        };
      }
      return { tabId, openedTab: true };
    } catch (error) {
      return {
        code: 'NAVIGATION_FAILED',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Polls the content script until it answers the ready ping.
   *
   * Unlike `TabManager.waitForContentReady`, this also works for an active tab
   * the manager does not own. The attempt count keeps the wait bounded even
   * when an injected clock/sleep never advances.
   */
  async function waitForSessionTabReady(tabId: number): Promise<boolean> {
    const attempts = Math.max(1, Math.ceil(sessionReadyTimeoutMs / sessionReadyPollIntervalMs));
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const response = await sendToTab(tabId, { type: CONTENT_PING_MESSAGE });
        if (isRecord(response) && response['ready'] === true) {
          return true;
        }
      } catch {
        // The tab may still be loading; retry until the bound is exhausted.
      }
      if (attempt + 1 < attempts) {
        await sleep(sessionReadyPollIntervalMs);
      }
    }
    return false;
  }

  async function startSession(requestId: string): Promise<SessionStartResult> {
    liveSessionRequests();
    const entry = sessionRequests.get(requestId);
    if (entry === undefined) {
      return failSession(
        'SESSION_REQUEST_NOT_FOUND',
        'the desktop session request is no longer pending',
      );
    }
    if (startingSessionRequests.has(requestId)) {
      return failSession(
        'SESSION_START_IN_PROGRESS',
        'this desktop session request is already starting',
      );
    }

    // The guard is set before the first await so two concurrent popup clicks
    // cannot both resolve a tab and send two different session ids.
    startingSessionRequests.add(requestId);
    try {
      const request = entry.request;
      if (!(await isPlatformEnabled(request.platform))) {
        return failSession(
          'PLATFORM_DISABLED',
          `the ${request.platform} platform is disabled in the extension popup`,
        );
      }
      const adapter = registry.get(request.platform);
      if (adapter === undefined || adapter.version === UNSUPPORTED_ADAPTER_VERSION) {
        return failSession(
          'UNSUPPORTED_PLATFORM',
          `the ${request.platform} adapter is not supported yet`,
        );
      }

      const resolved = await resolveSessionTab(request);
      if ('code' in resolved) {
        return { ok: false, code: resolved.code, message: resolved.message };
      }

      if (!(await waitForSessionTabReady(resolved.tabId))) {
        return failSession(
          'CONTENT_NOT_READY',
          `the content script in tab ${resolved.tabId} did not answer the ready ping`,
        );
      }

      const sessionId = `session:${newId()}`;
      try {
        const response = await sendToTab(
          resolved.tabId,
          buildSessionArmMessage(request, sessionId),
        );
        if (isRecord(response) && response['ok'] === false) {
          return failSession(
            'ARM_FAILED',
            typeof response['error'] === 'string'
              ? response['error']
              : 'the content script refused the session arm message',
          );
        }
      } catch (error) {
        return failSession('ARM_FAILED', error instanceof Error ? error.message : String(error));
      }

      // The request is consumed only after the page accepted the arm, so a
      // failed navigation/arm can be retried while the badge stays visible.
      sessionRequests.delete(requestId);
      updateSessionBadge();
      return { ok: true, sessionId, tabId: resolved.tabId, openedTab: resolved.openedTab };
    } finally {
      startingSessionRequests.delete(requestId);
    }
  }

  function rememberSessionTab(sessionId: string, tabId: number): void {
    remember(sessionTabs, sessionId, { tabId, updatedAt: clock() }, maxSessionTabs);
  }

  function sessionForTab(tabId: number): string | undefined {
    let found: string | undefined;
    for (const [sessionId, binding] of sessionTabs) {
      if (binding.tabId === tabId) {
        found = sessionId;
      }
    }
    return found;
  }

  function forgetSessionForTab(tabId: number): void {
    for (const [sessionId, binding] of sessionTabs) {
      if (binding.tabId === tabId) {
        sessionTabs.delete(sessionId);
      }
    }
  }

  function rememberBatch(batchId: string, tabId: number, mode: 'task' | 'session'): void {
    remember(batchTabs, batchId, { tabId, mode, at: clock() }, maxBatchBindings);
  }

  function liveBatch(batchId: string): BatchBinding | undefined {
    const binding = batchTabs.get(batchId);
    if (binding === undefined) {
      return undefined;
    }
    if (clock() - binding.at > sessionBindingTtlMs) {
      batchTabs.delete(batchId);
      return undefined;
    }
    return binding;
  }

  function forgetTab(tabId: number): void {
    forgetSessionForTab(tabId);
    for (const [batchId, binding] of batchTabs) {
      if (binding.tabId === tabId) {
        batchTabs.delete(batchId);
      }
    }
  }

  async function handleBatch(
    message: unknown,
    sender: Browser.runtime.MessageSender,
  ): Promise<unknown> {
    const parsed = SocialCaptureBatchPayloadSchema.safeParse(contentPayload(message));
    if (!parsed.success) {
      console.warn('[background-social] dropped a batch with an invalid payload');
      return { ok: false, code: 'INVALID_BATCH' };
    }

    const batch = parsed.data;
    if (batch.mode === 'task') {
      const taskId = batch.taskId;
      if (taskId === undefined) {
        return { ok: false, code: 'INVALID_BATCH' };
      }
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        // A task tab may reuse a tab that previously held a session page.
        forgetSessionForTab(tabId);
        rememberBatch(batch.batchId, tabId, 'task');
      }
      await dispatcher.handleContentMessage(taskId, message);
      return { ok: true };
    }

    const sessionId = batch.sessionId;
    const tabId = sender.tab?.id;
    if (sessionId === undefined || tabId === undefined) {
      // Without a sender tab there is nowhere to relay the desktop ack.
      console.warn('[background-social] dropped a session batch without a sender tab');
      return { ok: false, code: 'NO_SENDER_TAB' };
    }

    rememberSessionTab(sessionId, tabId);
    rememberBatch(batch.batchId, tabId, 'session');
    try {
      options.sendBatch(batch);
    } catch (error) {
      console.error('[background-social] could not forward a session batch', error);
      return { ok: false, code: 'SEND_FAILED' };
    }
    return { ok: true };
  }

  async function handleStatus(
    message: unknown,
    sender: Browser.runtime.MessageSender,
  ): Promise<unknown> {
    const parsed = SocialCaptureStatusSchema.safeParse(contentPayload(message));
    if (!parsed.success) {
      console.warn('[background-social] dropped a status with an invalid payload');
      return { ok: false, code: 'INVALID_STATUS' };
    }

    const status = parsed.data;
    const tabId = sender.tab?.id;
    if (tabId !== undefined && sessionForTab(tabId) !== undefined) {
      try {
        options.sendStatus(status);
      } catch (error) {
        console.error('[background-social] could not forward a session status', error);
        return { ok: false, code: 'SEND_FAILED' };
      }
      return { ok: true };
    }

    await dispatcher.handleContentMessage(status.taskId, message);
    return { ok: true };
  }

  async function handleTaskContent(
    message: unknown,
    sender: Browser.runtime.MessageSender,
  ): Promise<unknown> {
    const taskId = payloadTaskId(contentPayload(message));
    if (taskId === undefined) {
      return { ok: false, code: 'INVALID_TASK_MESSAGE' };
    }
    await dispatcher.handleContentMessage(taskId, message, sender.tab?.id);
    return { ok: true };
  }

  async function handleAck(ack: SocialCaptureAck): Promise<void> {
    const binding = liveBatch(ack.batchId);
    if (binding === undefined) {
      // Unknown (or already relayed) task ack: the dispatcher is the only
      // consumer that can still act on it.
      dispatcher.handleAck(ack);
      return;
    }

    // A retryable rejection keeps the binding: the content sender retries the
    // same batchId and its later accepted ack must still reach that tab.
    if (ack.status === 'accepted' || !ack.retryable) {
      batchTabs.delete(ack.batchId);
    }
    if (binding.mode === 'task') {
      // The dispatcher owns the task state machine; the content sender owns
      // the queue. Both need the same acknowledgement.
      dispatcher.handleAck(ack);
    }
    try {
      await sendToTab(binding.tabId, {
        type: SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE,
        ack,
      });
    } catch {
      // The user may have closed or navigated the tab; the desktop still owns
      // the batch, so there is nothing else to relay.
    }
  }

  return {
    dispatcher,

    async handleRuntimeMessage(
      message: unknown,
      sender: Browser.runtime.MessageSender,
    ): Promise<unknown> {
      if (!isRecord(message)) {
        return undefined;
      }
      switch (message['type']) {
        case SOCIAL_CAPTURE_READY_MESSAGE:
          // The content script pings on every inject; answering is idempotent
          // and lets TabManager's poll observe readiness.
          return { ok: true, ready: true };
        case SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE:
          return handleBatch(message, sender);
        case SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE:
          return handleStatus(message, sender);
        case SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE:
        case SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE:
          return handleTaskContent(message, sender);
        default:
          return undefined;
      }
    },

    async handleEnvelope(envelope: MessageEnvelope): Promise<void> {
      if (envelope.source !== 'desktop' || envelope.target !== 'extension') {
        return;
      }

      switch (envelope.type) {
        case SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE: {
          const parsed = SocialCaptureTaskSchema.safeParse(envelope.payload);
          if (!parsed.success) {
            console.error('[background-social] dropped a task with an invalid payload');
            return;
          }
          if (!(await isPlatformEnabled(parsed.data.platform))) {
            // Reject before creating a task or opening a tab. The desktop
            // sees a stable failed status instead of a silent drop.
            try {
              options.sendStatus({
                taskId: parsed.data.taskId,
                status: 'failed',
                errorCode: 'PLATFORM_DISABLED',
                message: `the ${parsed.data.platform} platform is disabled in the extension popup`,
              });
            } catch (error) {
              console.error('[background-social] could not send the disabled status', error);
            }
            return;
          }
          try {
            await dispatcher.accept(parsed.data);
          } catch (error) {
            console.error('[background-social] could not accept a task', error);
          }
          return;
        }
        case SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE: {
          const taskId = payloadTaskId(envelope.payload) ?? envelope.correlationId ?? '';
          if (taskId.length === 0) {
            return;
          }
          try {
            await dispatcher.cancel(taskId);
          } catch (error) {
            console.error('[background-social] could not cancel a task', error);
          }
          return;
        }
        case SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE: {
          const parsed = SocialCaptureAckSchema.safeParse(envelope.payload);
          if (!parsed.success) {
            console.error('[background-social] dropped an ack with an invalid payload');
            return;
          }
          await handleAck(parsed.data);
          return;
        }
        case SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE: {
          const parsed = SocialCaptureSessionRequestSchema.safeParse(envelope.payload);
          if (!parsed.success) {
            console.error('[background-social] dropped a session request with an invalid payload');
            return;
          }
          rememberSessionRequest(parsed.data);
          return;
        }
        default:
          return;
      }
    },

    handleTabClosed(tabId: number): void {
      forgetTab(tabId);
      // The dispatcher owns task tabs: a closed search/detail tab must settle
      // the task instead of waiting for a phase-complete message forever.
      dispatcher.handleTabClosed(tabId);
    },

    sessionTabCount(): number {
      return sessionTabs.size;
    },

    takePendingSessionRequest,
    pendingSessionRequestCount,
    startSession,
  };
}
