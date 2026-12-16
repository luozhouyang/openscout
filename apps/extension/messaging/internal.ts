import {
  COLLECT_PLATFORMS,
  IsoDateSchema,
  type AuthState,
  type CollectPlatform,
  type SocialCaptureSessionRequest,
} from '@product-scout/contracts';
import { browser, type Browser } from 'wxt/browser';

import { isPlatformId, type PlatformId } from '../src/platforms/catalog.ts';
import {
  isSocialDebugExportResponse,
  isSocialDebugStatusResponse,
  SOCIAL_DEBUG_EXPORT_REQUEST,
  SOCIAL_DEBUG_STATUS_REQUEST,
  type SocialDebugExportResult,
  type SocialDebugResponse,
} from '../src/host/social/debug-capture.ts';
import type { PlatformStatusTable } from '../src/platforms/status.ts';
import type { CollectionSchedule } from '../src/runtime/schedules/schedule.ts';
import type { PacingState } from '../src/runtime/task/pacing.ts';
import type { ConnectionStatus } from './channel-client';
import type { TaskRecord } from '../src/host/storage/db.ts';

/** Message type for requests from popup/options to the background worker. */
export const INTERNAL_MESSAGE_TYPE = 'pi.internal';

/** Message type broadcast by the background worker after state changes. */
export const STATE_CHANGED_MESSAGE_TYPE = 'pi.state-changed';

export type InternalAction =
  | 'state.request'
  | 'task.pause'
  | 'task.resume'
  | 'task.cancel'
  | 'channel.reconnect'
  | 'channel.repair'
  | 'desktop.open'
  | 'desktop.launch'
  | 'schedule.save'
  | 'schedule.remove'
  | 'schedule.run'
  | 'schedule.acknowledge'
  | 'pacing.clear'
  | 'session.start'
  | 'session.append'
  | 'session.stop'
  | 'session.retry-sync'
  | 'social.session.pending'
  | 'social.session.start'
  | 'platform.status.list'
  | 'platform.status.setEnabled'
  | 'platform.status.loginOpened'
  | 'social.debug.status'
  | 'social.debug.setEnabled';

export interface TaskActionRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'task.pause' | 'task.resume' | 'task.cancel';
  taskId: string;
}

export interface SimpleRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action:
    | 'state.request'
    | 'channel.reconnect'
    | 'channel.repair'
    | 'desktop.open'
    | 'desktop.launch'
    | 'social.session.pending'
    | 'platform.status.list'
    | 'social.debug.status';
}

export interface ScheduleSaveRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'schedule.save';
  schedule: unknown;
}

export interface ScheduleRemoveRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'schedule.remove';
  scheduleId: string;
}

export interface ScheduleRunRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'schedule.run';
  scheduleId: string;
}

export interface ScheduleAcknowledgeRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'schedule.acknowledge';
}

export interface PacingClearRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'pacing.clear';
  platform: string;
}

export type ScheduleRequest =
  | ScheduleSaveRequest
  | ScheduleRemoveRequest
  | ScheduleRunRequest
  | ScheduleAcknowledgeRequest;

export interface SessionStartRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'session.start';
  sessionId: string;
  platform: CollectPlatform;
  query?: string | undefined;
  url: string;
  /** Observed page login state; never a credential. */
  authState?: AuthState | undefined;
}

export interface SessionAppendRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'session.append';
  sessionId: string;
  platform: CollectPlatform;
  pageUrl: string;
  batchIndex: number;
  records: unknown[];
  extractedAt: string;
  authState?: AuthState | undefined;
  warnings?: string[] | undefined;
  completeness?: number | undefined;
}

export interface SessionStopRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'session.stop';
  sessionId: string;
  /** Stable reason, for example AUTH_STATE_CHANGED or NAVIGATION. */
  errorCode?: string | undefined;
}

export interface SessionRetrySyncRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'session.retry-sync';
  sessionId: string;
}

export interface SocialDebugSetEnabledRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'social.debug.setEnabled';
  enabled: boolean;
}

export interface SocialSessionStartRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'social.session.start';
  /** Id of the desktop request currently shown in the popup. */
  requestId: string;
}

export interface PlatformSetEnabledRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'platform.status.setEnabled';
  platform: PlatformId;
  enabled: boolean;
}

export interface PlatformLoginOpenedRequest {
  type: typeof INTERNAL_MESSAGE_TYPE;
  action: 'platform.status.loginOpened';
  platform: PlatformId;
  /** Tab opened by the popup; closing it clears the waiting state. */
  tabId?: number;
}

export type SessionRequest =
  | SessionStartRequest
  | SessionAppendRequest
  | SessionStopRequest
  | SessionRetrySyncRequest;

/** Desktop-initiated social session messages handled by the popup. */
export type SocialSessionRequest = SocialSessionStartRequest;

export type InternalRequest =
  | TaskActionRequest
  | SimpleRequest
  | ScheduleRequest
  | PacingClearRequest
  | SessionRequest
  | SocialSessionRequest
  | PlatformSetEnabledRequest
  | PlatformLoginOpenedRequest
  | SocialDebugSetEnabledRequest;

/** Serializable snapshot rendered by popup and options. */
export interface ExtensionState {
  connection: ConnectionStatus;
  /** Null when the channel has not reported yet. */
  connectionError: string | null;
  extensionId: string;
  tasks: TaskRecord[];
  activeTask: TaskRecord | null;
  resultCount: number;
  /** Quick adds persisted locally but not yet acknowledged by the desktop. */
  unsyncedQuickCount: number;
  /** Last quick-add failure; cleared by the next successful add or ack. */
  quickAddLastError: { message: string; at: string } | null;
  /** Last persisted `task.failed` code, for the popup's error state. */
  lastErrorCode: string | null;
  /** Extension-local collection schedules. */
  schedules: CollectionSchedule[];
  /** Reminded schedules the user has not acknowledged in options yet. */
  dueReminderCount: number;
  /** Persisted platform request budgets and cooldown/pause state. */
  pacing: PacingState[];
  /** Running user-assisted capture session; never dispatched as a task. */
  activeSession?: TaskRecord | null;
  /** Per-platform enablement and last observed login state. */
  platformStatuses: PlatformStatusTable;
}

export interface InternalFailure {
  ok: false;
  error: string;
  /** Stable reason code the UI can localize; absent for unexpected failures. */
  code?: string;
}

export interface SocialSessionStarted {
  sessionId: string;
  tabId: number;
}

export type InternalResponse =
  | {
      ok: true;
      state: ExtensionState;
      /** Pending desktop request, or null when none is live. */
      pending?: SocialCaptureSessionRequest | null;
      /** Set by a successful `social.session.start`. */
      session?: SocialSessionStarted;
      /** Dev-only debug-recording flag read or written by the popup. */
      debug?: { enabled: boolean };
    }
  | InternalFailure;

export interface StateChangedMessage {
  type: typeof STATE_CHANGED_MESSAGE_TYPE;
  state: ExtensionState;
}

const TASK_ACTIONS = new Set(['task.pause', 'task.resume', 'task.cancel']);
const SIMPLE_ACTIONS = new Set([
  'state.request',
  'channel.reconnect',
  'channel.repair',
  'desktop.open',
  'desktop.launch',
  'social.session.pending',
  'platform.status.list',
  'social.debug.status',
]);
const SESSION_ID_PATTERN =
  /^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SESSION_PLATFORMS: ReadonlySet<string> = new Set(COLLECT_PLATFORMS);
const MAX_SESSION_QUERY_LENGTH = 500;
const MAX_SESSION_URL_LENGTH = 2048;
const MAX_SESSION_WARNINGS = 50;
const MAX_SESSION_WARNING_LENGTH = 500;
const MAX_SESSION_ERROR_CODE_LENGTH = 64;
const MAX_SESSION_REQUEST_ID_LENGTH = 200;

function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

function isSessionPlatform(value: unknown): value is CollectPlatform {
  return typeof value === 'string' && SESSION_PLATFORMS.has(value);
}

function isAuthState(value: unknown): value is AuthState {
  return value === 'authenticated' || value === 'anonymous' || value === 'unknown';
}

function isOptionalAuthState(value: unknown): boolean {
  return value === undefined || isAuthState(value);
}

function isBoundedStringArray(
  value: unknown,
  maxEntries: number,
  maxLength: number,
): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxEntries &&
    value.every((entry) => typeof entry === 'string' && entry.length <= maxLength)
  );
}

function isOptionalBoundedString(value: unknown, maxLength: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= maxLength);
}

export function isInternalRequest(value: unknown): value is InternalRequest {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  if (record['type'] !== INTERNAL_MESSAGE_TYPE || typeof record['action'] !== 'string') {
    return false;
  }

  const action = record['action'];
  if (TASK_ACTIONS.has(action)) {
    return typeof record['taskId'] === 'string' && record['taskId'].length > 0;
  }
  if (SIMPLE_ACTIONS.has(action)) {
    return true;
  }
  if (action === 'schedule.save') {
    return record['schedule'] !== undefined;
  }
  if (action === 'schedule.remove' || action === 'schedule.run') {
    return typeof record['scheduleId'] === 'string' && record['scheduleId'].length > 0;
  }
  if (action === 'schedule.acknowledge') {
    return true;
  }
  if (action === 'pacing.clear') {
    return typeof record['platform'] === 'string' && record['platform'].length > 0;
  }
  if (action === 'session.start') {
    return (
      isSessionId(record['sessionId']) &&
      isSessionPlatform(record['platform']) &&
      typeof record['url'] === 'string' &&
      record['url'].length > 0 &&
      record['url'].length <= MAX_SESSION_URL_LENGTH &&
      isOptionalBoundedString(record['query'], MAX_SESSION_QUERY_LENGTH) &&
      isOptionalAuthState(record['authState'])
    );
  }
  if (action === 'session.append') {
    return (
      isSessionId(record['sessionId']) &&
      isSessionPlatform(record['platform']) &&
      typeof record['pageUrl'] === 'string' &&
      record['pageUrl'].length > 0 &&
      record['pageUrl'].length <= MAX_SESSION_URL_LENGTH &&
      typeof record['batchIndex'] === 'number' &&
      Number.isInteger(record['batchIndex']) &&
      record['batchIndex'] >= 0 &&
      Array.isArray(record['records']) &&
      record['records'].length <= 100 &&
      typeof record['extractedAt'] === 'string' &&
      IsoDateSchema.safeParse(record['extractedAt']).success &&
      isOptionalAuthState(record['authState']) &&
      (record['warnings'] === undefined ||
        isBoundedStringArray(
          record['warnings'],
          MAX_SESSION_WARNINGS,
          MAX_SESSION_WARNING_LENGTH,
        )) &&
      (record['completeness'] === undefined ||
        (typeof record['completeness'] === 'number' &&
          record['completeness'] >= 0 &&
          record['completeness'] <= 1))
    );
  }
  if (action === 'session.stop') {
    return (
      isSessionId(record['sessionId']) &&
      isOptionalBoundedString(record['errorCode'], MAX_SESSION_ERROR_CODE_LENGTH)
    );
  }
  if (action === 'session.retry-sync') {
    return isSessionId(record['sessionId']);
  }
  if (action === 'social.session.start') {
    // Bounded because the id crosses a runtime message and is kept in a map.
    return (
      typeof record['requestId'] === 'string' &&
      record['requestId'].length > 0 &&
      record['requestId'].length <= MAX_SESSION_REQUEST_ID_LENGTH
    );
  }
  if (action === 'platform.status.setEnabled') {
    return isPlatformId(record['platform']) && typeof record['enabled'] === 'boolean';
  }
  if (action === 'social.debug.setEnabled') {
    return typeof record['enabled'] === 'boolean';
  }
  if (action === 'platform.status.loginOpened') {
    const tabId = record['tabId'];
    return (
      isPlatformId(record['platform']) &&
      (tabId === undefined ||
        (typeof tabId === 'number' && Number.isSafeInteger(tabId) && tabId > 0))
    );
  }
  return false;
}

export function isStateChangedMessage(value: unknown): value is StateChangedMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['type'] === STATE_CHANGED_MESSAGE_TYPE
  );
}

function isInternalResponse(value: unknown): value is InternalResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)['ok'] === 'boolean'
  );
}

/** Sends a request to the background worker. Never throws. */
export async function sendInternalRequest(request: InternalRequest): Promise<InternalResponse> {
  try {
    const response: unknown = await browser.runtime.sendMessage(request);
    if (isInternalResponse(response)) {
      return response;
    }
    return { ok: false, error: 'Background returned an invalid response' };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Background worker is unavailable',
    };
  }
}

/** Registers the background-side request handler. Returns an unsubscribe. */
export function onInternalRequest(
  handler: (
    request: InternalRequest,
    sender?: Browser.runtime.MessageSender,
  ) => Promise<InternalResponse>,
): () => void {
  const listener = (
    message: unknown,
    sender: Browser.runtime.MessageSender,
  ): Promise<InternalResponse> | undefined => {
    if (!isInternalRequest(message)) {
      return undefined;
    }
    return handler(message, sender);
  };

  browser.runtime.onMessage.addListener(listener);
  return () => {
    browser.runtime.onMessage.removeListener(listener);
  };
}

/** Re-exported so the popup has one import site for debug message names. */
export { SOCIAL_DEBUG_EXPORT_REQUEST, SOCIAL_DEBUG_STATUS_REQUEST };

/**
 * Asks the active social tab for its debug buffer counters.
 *
 * The popup talks to the content script directly. Routing the raw debug buffer
 * through the background would add a second hop without any authorization
 * benefit: the popup already has tabs.sendMessage and the content script
 * validates the extension sender. The background only persists the toggle.
 */
export async function requestSocialDebugStatus(tabId: number): Promise<SocialDebugResponse> {
  try {
    const response: unknown = await browser.tabs.sendMessage(tabId, {
      type: SOCIAL_DEBUG_STATUS_REQUEST,
    });
    if (isSocialDebugStatusResponse(response)) {
      return response;
    }
    return {
      ok: false,
      code: 'DEBUG_UNAVAILABLE',
      error: 'The page returned an invalid debug status',
    };
  } catch (error) {
    return {
      ok: false,
      code: 'DEBUG_UNAVAILABLE',
      error: error instanceof Error ? error.message : 'The page is not reachable',
    };
  }
}

/** Asks the active social tab for a bounded export. Never routes it via the background. */
export async function requestSocialDebugExport(tabId: number): Promise<SocialDebugExportResult> {
  try {
    const response: unknown = await browser.tabs.sendMessage(tabId, {
      type: SOCIAL_DEBUG_EXPORT_REQUEST,
    });
    if (isSocialDebugExportResponse(response)) {
      return response;
    }
    if (
      typeof response === 'object' &&
      response !== null &&
      (response as Record<string, unknown>)['ok'] === false &&
      typeof (response as Record<string, unknown>)['code'] === 'string' &&
      typeof (response as Record<string, unknown>)['error'] === 'string'
    ) {
      return response as SocialDebugExportResult;
    }
    return {
      ok: false,
      code: 'DEBUG_UNAVAILABLE',
      error: 'The page returned an invalid debug export',
    };
  } catch (error) {
    return {
      ok: false,
      code: 'DEBUG_UNAVAILABLE',
      error: error instanceof Error ? error.message : 'The page is not reachable',
    };
  }
}

/** Broadcasts a state snapshot to any open popup/options page. */
export function broadcastState(state: ExtensionState): void {
  const message: StateChangedMessage = { type: STATE_CHANGED_MESSAGE_TYPE, state };
  // No receiver is the normal case when no popup is open.
  void browser.runtime.sendMessage(message).catch(() => undefined);
}

/** Subscribes a popup/options page to state broadcasts. */
export function onStateChanged(listener: (state: ExtensionState) => void): () => void {
  const listenerWrapper = (message: unknown): void => {
    if (isStateChangedMessage(message)) {
      listener(message.state);
    }
  };

  browser.runtime.onMessage.addListener(listenerWrapper);
  return () => {
    browser.runtime.onMessage.removeListener(listenerWrapper);
  };
}
