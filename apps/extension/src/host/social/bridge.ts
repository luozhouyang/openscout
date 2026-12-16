import {
  IsoDateSchema,
  SocialSignalSubjectTypeSchema,
  type SocialSignalSubjectType,
} from '@product-scout/contracts';

import { SOCIAL_HOOK_CHANNEL } from './hook.ts';

/**
 * Isolated-world bridge for MAIN-world capture messages.
 *
 * The page can observe and forge `window.postMessage` traffic, so every fact
 * here is untrusted until it passes these checks: the sender must be this
 * page's window, the origin must be the page origin, the payload must carry the
 * hook channel, the response URL must be HTTPS, the body must serialize within
 * the 5 MiB cap and the metadata must be well-typed. Any failure returns
 * `undefined`; parsing never throws.
 */

/** Maximum serialized body size accepted from the page (design §5.2). */
export const SOCIAL_HOOK_MAX_BODY_BYTES = 5 * 1024 * 1024;

/** How a captured body reached the isolated world. */
export type SocialObservationSource = 'network' | 'embedded' | 'dom';

/** A hook message that passed every isolated-world check. */
export interface SocialHookObservation {
  /** Allowlisted response URL; HTTPS and parseable. */
  url: URL;
  /** HTTP status reported by the page hook. */
  status: number;
  /** Response content type reported by the page hook. */
  contentType: string;
  /** Parsed JSON body, still untrusted by the adapter. */
  body: unknown;
  /** Capture timestamp, ISO-8601 with an explicit offset or `Z`. */
  capturedAt: string;
  /** Network response (default), embedded page JSON, or a DOM snapshot. */
  source: SocialObservationSource;
}

function isObservationSource(value: unknown): value is SocialObservationSource {
  return value === 'network' || value === 'embedded' || value === 'dom';
}

/** The `MessageEvent` fields the bridge inspects. */
export type HookMessageEvent = Pick<MessageEvent, 'source' | 'origin' | 'data'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** UTF-8 length of a JSON-serialized value, or undefined when unserializable. */
function serializedByteLength(value: unknown): number | undefined {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      return undefined;
    }
    if (typeof TextEncoder === 'undefined') {
      // Without a UTF-8 encoder a multi-byte body could pass the cap.
      return undefined;
    }
    return new TextEncoder().encode(serialized).byteLength;
  } catch {
    return undefined;
  }
}

function currentWindow(): unknown {
  return typeof window === 'undefined' ? undefined : window;
}

/**
 * Validates one `window.message` event against the page context.
 *
 * @param event Raw event facts. Only `source`, `origin` and `data` are read.
 * @param pageUrl Current page URL; its origin must match the event origin.
 * @param expectedSource Window that must have sent the message. Defaults to the
 *   current window, and can be injected by tests or another realm.
 * @returns The validated observation, or `undefined` for any forged, stale or
 *   malformed message.
 */
export function parseHookMessage(
  event: HookMessageEvent,
  pageUrl: URL,
  expectedSource: unknown = currentWindow(),
): SocialHookObservation | undefined {
  try {
    // A message from an iframe, an extension or another realm must never pass.
    if (expectedSource === undefined || event.source !== expectedSource) {
      return undefined;
    }
    if (pageUrl.origin !== event.origin) {
      return undefined;
    }

    const payload = event.data;
    if (!isRecord(payload) || payload['channel'] !== SOCIAL_HOOK_CHANNEL) {
      return undefined;
    }

    const rawUrl = payload['url'];
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
      return undefined;
    }
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') {
      return undefined;
    }

    const body = payload['body'];
    if (body === undefined) {
      return undefined;
    }
    const bytes = serializedByteLength(body);
    if (bytes === undefined || bytes > SOCIAL_HOOK_MAX_BODY_BYTES) {
      return undefined;
    }

    const capturedAt = payload['capturedAt'];
    if (typeof capturedAt !== 'string' || !IsoDateSchema.safeParse(capturedAt).success) {
      return undefined;
    }

    const status = payload['status'];
    if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
      return undefined;
    }

    const contentType = payload['contentType'];
    if (typeof contentType !== 'string' || contentType.length === 0) {
      return undefined;
    }

    const rawSource = payload['source'];
    if (rawSource !== undefined && !isObservationSource(rawSource)) {
      return undefined;
    }
    const source: SocialObservationSource = rawSource ?? 'network';

    return { url, status, contentType, body, capturedAt, source };
  } catch {
    // Hostile getters, a broken proxy or an invalid page URL are all rejects.
    return undefined;
  }
}

/**
 * Runtime message types between the background runner and this content script
 * (design §5.4). They are plain objects, not wire envelopes: both sides live
 * inside the extension and the background still validates the task payload.
 */
export const SOCIAL_CAPTURE_ARM_MESSAGE = 'social.capture.arm';
export const SOCIAL_CAPTURE_STOP_MESSAGE = 'social.capture.stop';
export const SOCIAL_CAPTURE_READY_MESSAGE = 'social.capture.ready';

/** Capture depth accepted by an arm message. */
export type SocialCaptureDepth = 'posts' | 'posts_metrics' | 'posts_metrics_comments';

/** Subject a capture run is anchored to. */
export interface SocialCaptureSubject {
  type: SocialSignalSubjectType;
  id: string;
}

/**
 * Armed state stored by the content script until the session controller lands
 * in Task B6. Every field is optional because a task may omit its subject.
 */
export interface SocialCaptureArmState {
  taskId?: string;
  sessionId?: string;
  depth?: SocialCaptureDepth;
  subject?: SocialCaptureSubject;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isDepth(value: unknown): value is SocialCaptureDepth {
  return value === 'posts' || value === 'posts_metrics' || value === 'posts_metrics_comments';
}

/**
 * Reads a `social.capture.arm` request.
 *
 * A request that names both a task and a session, or that carries a malformed
 * subject, is rejected as a whole instead of being partially applied.
 */
export function parseSocialCaptureArm(message: unknown): SocialCaptureArmState | undefined {
  if (!isRecord(message) || message['type'] !== SOCIAL_CAPTURE_ARM_MESSAGE) {
    return undefined;
  }

  const taskId = message['taskId'];
  const sessionId = message['sessionId'];
  if (taskId !== undefined && !isNonEmptyString(taskId)) {
    return undefined;
  }
  if (sessionId !== undefined && !isNonEmptyString(sessionId)) {
    return undefined;
  }
  if (taskId !== undefined && sessionId !== undefined) {
    return undefined;
  }

  const depth = message['depth'];
  if (depth !== undefined && !isDepth(depth)) {
    return undefined;
  }

  let subject: SocialCaptureSubject | undefined;
  const rawSubject = message['subject'];
  if (rawSubject !== undefined) {
    if (!isRecord(rawSubject)) {
      return undefined;
    }
    const type = SocialSignalSubjectTypeSchema.safeParse(rawSubject['type']);
    const id = rawSubject['id'];
    if (!type.success || !isNonEmptyString(id)) {
      return undefined;
    }
    subject = { type: type.data, id };
  }

  return {
    ...(taskId === undefined ? {} : { taskId }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(depth === undefined ? {} : { depth }),
    ...(subject === undefined ? {} : { subject }),
  };
}

/** Whether the message asks the page to stop capturing. */
export function isSocialCaptureStop(message: unknown): boolean {
  return isRecord(message) && message['type'] === SOCIAL_CAPTURE_STOP_MESSAGE;
}
