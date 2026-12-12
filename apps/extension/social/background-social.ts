import {
  SOCIAL_CAPTURE_ACK_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
  SocialCaptureAckSchema,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureStatusSchema,
  SocialCaptureTaskSchema,
  type MessageEnvelope,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureStatus,
} from '@product-scout/contracts';
import { browser, type Browser } from 'wxt/browser';

import type { TabManager } from '../task-engine/tab-manager.ts';
import { SOCIAL_CAPTURE_READY_MESSAGE } from './bridge.ts';
import {
  createSocialTaskDispatcher,
  SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE,
  SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
  type SocialTaskDispatcher,
} from './task-dispatcher.ts';
import { SOCIAL_CAPTURE_CONTENT_ACK_MESSAGE } from './session-wiring.ts';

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
  /** Monotonic clock in milliseconds for the session-binding TTL. */
  clock?: () => number;
  maxSessionTabs?: number;
  maxBatchBindings?: number;
  sessionBindingTtlMs?: number;
}

export interface BackgroundSocial {
  dispatcher: SocialTaskDispatcher;
  /** Handles one content-script runtime message; returns undefined when unrelated. */
  handleRuntimeMessage(message: unknown, sender: Browser.runtime.MessageSender): Promise<unknown>;
  /** Handles `social.capture.task`, `social.capture.cancel` and `social.capture.ack`. */
  handleEnvelope(envelope: MessageEnvelope): Promise<void>;
  /** Forgets every batch and session binding owned by a closed tab. */
  handleTabClosed(tabId: number): void;
  /** Bounded number of remembered session tabs (tests/diagnostics). */
  sessionTabCount(): number;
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
  };
}
