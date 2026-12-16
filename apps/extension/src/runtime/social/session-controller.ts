/**
 * User-assisted social capture session.
 *
 * The controller runs only after the overlay's user gesture and never navigates
 * to a detail page on its own. It scrolls the current page at a jittered pace,
 * expands comments only on the current detail page, caps the session at design
 * §5.3 limits and emits one validated `social.capture.batch` done payload when
 * the session stops.
 *
 * Records and comments come from the isolated-world normalizer through the
 * injected scroll/comment-expansion callbacks. Every record still passes its
 * contract before it can enter a batch, and comments are deduped by
 * `platform + externalId`.
 */

import {
  SocialCaptureBatchPayloadSchema,
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  SocialSignalSubjectTypeSchema,
  type SocialCaptureBatchPayload,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialCaptureSubject,
  type SocialPlatform,
} from '@product-scout/contracts';
import { newId } from '@product-scout/shared';

import type { SocialPageKind } from './adapters/types.ts';
import type { ScrollOutcome } from './scroll.ts';

/** Live status of one session controller. */
export type SocialSessionStatus = 'idle' | 'running' | 'stopped';

/** Stable reasons a session stops; emitted in state for the overlay. */
export type SocialSessionStopReason =
  | 'user-stop'
  | 'navigation'
  | 'anti-bot'
  | 'posts-cap'
  | 'steps-cap'
  | 'comments-cap'
  | 'no-new-items'
  | 'error';

/** Platform signal that collection must stop instead of retrying. */
export type SocialSessionAntiBotSignal =
  | boolean
  | {
      code?: string;
      message?: string;
    };

/** What scrolling the current page revealed. */
export interface SocialSessionStepResult {
  /** Whether the scroll rendered new cards; omitted callbacks use record counts. */
  outcome?: ScrollOutcome;
  /** Normalized posts newly observed since the previous step. */
  posts?: readonly SocialCaptureRecord[];
  /** Normalized comments newly observed since the previous step. */
  comments?: readonly SocialCaptureComment[];
  /** Page URL after the step, for navigation detection. */
  pageUrl?: string;
  /** Page kind after the step; comments expand only on `detail`. */
  pageKind?: SocialPageKind;
  /** A captcha, block or challenge surfaced by the page. */
  antiBot?: SocialSessionAntiBotSignal;
  warnings?: readonly string[];
}

/** A step may be either outcome string for direct jittered-scroller reuse. */
export type SocialSessionScrollStep = ScrollOutcome | SocialSessionStepResult;

/** The scroll source a session drives; `createJitteredScroller` satisfies it. */
export interface SocialSessionScroll {
  /** Performs one jittered scroll and resolves with what the page revealed. */
  step(): Promise<SocialSessionScrollStep>;
  /** Pauses scrolling after a user scroll, click or key press. */
  pauseForUserInput(milliseconds?: number): void;
  /** Whether a user-input pause is still active. */
  isPaused?(): boolean;
}

/** Comments discovered after expanding the current detail page. */
export interface SocialSessionExpansionResult {
  posts?: readonly SocialCaptureRecord[];
  comments?: readonly SocialCaptureComment[];
  pageUrl?: string;
  pageKind?: SocialPageKind;
  antiBot?: SocialSessionAntiBotSignal;
  warnings?: readonly string[];
}

/** Expands comments on the current detail page; must never navigate. */
export type SocialSessionExpandComments = () =>
  | SocialSessionExpansionResult
  | void
  | Promise<SocialSessionExpansionResult | void>;

/** Design §5.3 session limits. Callers may lower them, never raise them. */
export interface SocialSessionCaps {
  /** Maximum unique new posts in one session. */
  maxPosts: number;
  /** Maximum automatic scroll steps in one session. */
  maxSteps: number;
  /** Maximum comment-expansion steps in one session. */
  maxCommentSteps: number;
  /** Maximum comments captured from one post. */
  maxCommentsPerPost: number;
  /** Maximum comments captured in the whole session. */
  maxComments: number;
}

export const DEFAULT_SOCIAL_SESSION_CAPS: Readonly<SocialSessionCaps> = Object.freeze({
  maxPosts: 100,
  maxSteps: 20,
  maxCommentSteps: 20,
  maxCommentsPerPost: 100,
  maxComments: 500,
});

/** Snapshot the overlay reads after start, stop and progress changes. */
export interface SocialSessionState {
  status: SocialSessionStatus;
  sessionId?: string;
  platform?: SocialPlatform;
  /** Unique accepted posts. */
  posts: number;
  /** Unique accepted comments. */
  comments: number;
  /** Automatic scroll steps performed. */
  steps: number;
  /** Detail-page comment expansions performed. */
  commentSteps: number;
  stopReason?: SocialSessionStopReason;
  /** True while the five-second user-input pause is active. */
  paused: boolean;
  /** Stable code for an unexpected stop or a failed emit. */
  errorCode?: string;
  message?: string;
}

export interface SocialSessionControllerOptions {
  scroll: SocialSessionScroll;
  /** Omitted on a platform/page that cannot expand comments yet. */
  expandComments?: SocialSessionExpandComments;
  /** Receives the validated done batch; the entrypoint forwards it. */
  emit: (payload: SocialCaptureBatchPayload) => void | Promise<void>;
  /** Defaults to ISO now. */
  now?: () => string;
  /** Session-wide caps; `start` may lower individual caps further. */
  caps?: Partial<SocialSessionCaps>;
  /** Platform of this page when known; otherwise derived from the first item. */
  platform?: SocialPlatform;
  /** Search term shown to the desktop, when the page exposes one. */
  query?: string;
  /** Current page URL; navigation away stops the session. */
  currentPageUrl?: () => string;
  /** Defaults to a random social session id. */
  createSessionId?: () => string;
  /** Defaults to a random batch id. */
  createBatchId?: () => string;
}

export interface SocialSessionController {
  /**
   * Runs until a stop condition. The entrypoint calls this from the overlay's
   * user gesture; the controller never starts itself or navigates.
   */
  start(subject: SocialCaptureSubject, caps?: Partial<SocialSessionCaps>): Promise<void>;
  /** Stops an active session; the default reason is the user's stop. */
  stop(reason?: SocialSessionStopReason): void;
  /** Current snapshot; safe to call before, during and after a session. */
  state(): SocialSessionState;
}

const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 500;

const ANTI_BOT_CODES: ReadonlySet<string> = new Set([
  'RATE_LIMITED',
  'FORBIDDEN',
  'CAPTCHA',
  'BLOCKED',
  'AUTH_STATE_MISMATCH',
  'ACCESS_DENIED',
  'ANTI_BOT',
]);
const ANTI_BOT_REASONS: ReadonlySet<string> = new Set(['captcha', 'challenge', 'access_denied']);

type AntiBotDetails = { code?: string; message?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const code = error['code'];
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

function errorMessageOf(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === 'string' && error.length > 0 ? error : undefined;
}

/** Maps the extension's anti-bot error codes/reasons to one stop signal. */
function antiBotFromError(error: unknown): AntiBotDetails | undefined {
  if (!isRecord(error)) {
    return undefined;
  }
  const code = errorCodeOf(error);
  const context = isRecord(error['context']) ? error['context'] : undefined;
  const reason = context === undefined ? undefined : context['reason'];
  const antiBot =
    (code !== undefined && ANTI_BOT_CODES.has(code)) ||
    (typeof reason === 'string' && ANTI_BOT_REASONS.has(reason));
  if (!antiBot) {
    return undefined;
  }
  const message = errorMessageOf(error);
  return {
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
  };
}

function normalizeAntiBot(
  signal: SocialSessionAntiBotSignal | undefined,
): AntiBotDetails | undefined {
  if (signal === true) {
    return {};
  }
  if (!isRecord(signal)) {
    return undefined;
  }
  const code = signal['code'];
  const message = signal['message'];
  return {
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
    ...(typeof message === 'string' && message.length > 0 ? { message } : {}),
  };
}

function normalizeStep(raw: SocialSessionScrollStep): SocialSessionStepResult {
  if (raw === 'items' || raw === 'empty') {
    return { outcome: raw };
  }
  return isRecord(raw) ? raw : {};
}

function normalizeExpansion(
  raw: SocialSessionExpansionResult | void,
): SocialSessionExpansionResult {
  return isRecord(raw) ? raw : {};
}

function normalizePageUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function resolveCap(name: keyof SocialSessionCaps, value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_SOCIAL_SESSION_CAPS[name];
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return Math.min(value, DEFAULT_SOCIAL_SESSION_CAPS[name]);
}

function resolveCaps(
  base: Partial<SocialSessionCaps> | undefined,
  override: Partial<SocialSessionCaps> | undefined,
): SocialSessionCaps {
  const value = (name: keyof SocialSessionCaps): number =>
    resolveCap(name, override?.[name] ?? base?.[name]);
  return {
    maxPosts: value('maxPosts'),
    maxSteps: value('maxSteps'),
    maxCommentSteps: value('maxCommentSteps'),
    maxCommentsPerPost: value('maxCommentsPerPost'),
    maxComments: value('maxComments'),
  };
}

function validateSubject(subject: SocialCaptureSubject): SocialCaptureSubject {
  const type = SocialSignalSubjectTypeSchema.safeParse(subject.type);
  if (!type.success || typeof subject.id !== 'string' || subject.id.length === 0) {
    throw new TypeError('A session subject requires a valid type and a non-empty id');
  }
  return { type: type.data, id: subject.id };
}

class SessionController implements SocialSessionController {
  private readonly scroll: SocialSessionScroll;
  private readonly expandComments: SocialSessionExpandComments | undefined;
  private readonly emit: (payload: SocialCaptureBatchPayload) => void | Promise<void>;
  private readonly now: () => string;
  private readonly configuredCaps: Partial<SocialSessionCaps> | undefined;
  private readonly configuredPlatform: SocialPlatform | undefined;
  private readonly query: string | undefined;
  private readonly currentPageUrl: (() => string) | undefined;
  private readonly createSessionId: () => string;
  private readonly createBatchId: () => string;

  private status: SocialSessionStatus = 'idle';
  private subject: SocialCaptureSubject | undefined;
  private sessionId: string | undefined;
  private platform: SocialPlatform | undefined;
  private caps: SocialSessionCaps = DEFAULT_SOCIAL_SESSION_CAPS;
  private posts = 0;
  private comments = 0;
  private steps = 0;
  private commentSteps = 0;
  private stopReason: SocialSessionStopReason | undefined;
  private errorCode: string | undefined;
  private message: string | undefined;
  private emptySteps = 0;
  private batchIndex = 0;
  private flushed = false;
  private startedPageUrl: string | undefined;
  private lastPageUrl: string | undefined;
  private capturedPageUrl: string | undefined;
  private pendingPosts: SocialCaptureRecord[] = [];
  private pendingComments: SocialCaptureComment[] = [];
  private seenPosts = new Set<string>();
  private seenComments = new Set<string>();
  private commentsPerPost = new Map<string, number>();
  private warnings: string[] = [];

  constructor(options: SocialSessionControllerOptions) {
    this.scroll = options.scroll;
    this.expandComments = options.expandComments;
    this.emit = options.emit;
    this.now = options.now ?? (() => new Date().toISOString());
    this.configuredCaps = options.caps;
    this.configuredPlatform = options.platform;
    this.query = options.query;
    this.currentPageUrl = options.currentPageUrl;
    this.createSessionId = options.createSessionId ?? (() => `social-session:${newId()}`);
    this.createBatchId = options.createBatchId ?? (() => `social-batch:${newId()}`);
  }

  async start(subject: SocialCaptureSubject, caps?: Partial<SocialSessionCaps>): Promise<void> {
    if (this.status !== 'idle') {
      return;
    }

    this.subject = validateSubject(subject);
    this.caps = resolveCaps(this.configuredCaps, caps);
    this.sessionId = this.createSessionId();
    this.platform = this.configuredPlatform;
    this.posts = 0;
    this.comments = 0;
    this.steps = 0;
    this.commentSteps = 0;
    this.stopReason = undefined;
    this.errorCode = undefined;
    this.message = undefined;
    this.emptySteps = 0;
    this.batchIndex = 0;
    this.flushed = false;
    this.startedPageUrl = undefined;
    this.lastPageUrl = undefined;
    this.capturedPageUrl = undefined;
    this.pendingPosts = [];
    this.pendingComments = [];
    this.seenPosts = new Set();
    this.seenComments = new Set();
    this.commentsPerPost = new Map();
    this.warnings = [];
    this.status = 'running';

    if (this.currentPageUrl !== undefined) {
      this.observePageUrl(this.currentPageUrl());
    }

    try {
      while (this.status === 'running') {
        if (this.steps >= this.caps.maxSteps) {
          this.requestStop('steps-cap');
          break;
        }

        this.checkNavigation();
        if (this.status !== 'running') {
          break;
        }

        const step = normalizeStep(await this.scroll.step());
        // A user stop or an emit-side stop arrived while scrolling: never accept
        // records from the page after the stop.
        if (this.status !== 'running') {
          break;
        }

        // The page scrolled even when the result is rejected below.
        this.steps += 1;
        const stepAntiBot = normalizeAntiBot(step.antiBot);
        this.observePageUrl(step.pageUrl);
        if (stepAntiBot !== undefined) {
          this.requestStop('anti-bot', stepAntiBot.code ?? 'ANTI_BOT', stepAntiBot.message);
          break;
        }
        if (this.navigationDetected()) {
          this.requestStop('navigation');
          break;
        }

        this.addWarnings(step.warnings);
        const stepAdded = this.acceptPosts(step.posts) + this.acceptComments(step.comments);
        let added = stepAdded;
        if (stepAdded > 0) {
          this.capturedPageUrl = this.lastPageUrl;
        }

        if (this.capReached()) {
          break;
        }

        if (step.pageKind === 'detail' && this.canExpandComments()) {
          const expansion = normalizeExpansion(await this.expandComments?.());
          if (this.status !== 'running') {
            break;
          }

          const expansionAntiBot = normalizeAntiBot(expansion.antiBot);
          this.observePageUrl(expansion.pageUrl);
          if (expansionAntiBot !== undefined) {
            this.requestStop(
              'anti-bot',
              expansionAntiBot.code ?? 'ANTI_BOT',
              expansionAntiBot.message,
            );
            break;
          }
          if (this.navigationDetected()) {
            this.requestStop('navigation');
            break;
          }

          this.commentSteps += 1;
          this.addWarnings(expansion.warnings);
          const expansionAdded =
            this.acceptPosts(expansion.posts) + this.acceptComments(expansion.comments);
          added += expansionAdded;
          if (expansionAdded > 0) {
            this.capturedPageUrl = this.lastPageUrl;
          }

          if (this.capReached()) {
            break;
          }
        }

        // Trust the scroller's own outcome when the normalizer has not exposed
        // records yet; a step that rendered items is never "empty".
        const revealedItems = step.outcome === 'items';
        this.emptySteps = added > 0 || revealedItems ? 0 : this.emptySteps + 1;
        if (this.emptySteps >= 2) {
          this.requestStop('no-new-items');
          break;
        }
        if (this.steps >= this.caps.maxSteps) {
          this.requestStop('steps-cap');
          break;
        }
      }
    } catch (error) {
      const antiBot = antiBotFromError(error);
      if (antiBot !== undefined) {
        this.requestStop('anti-bot', antiBot.code ?? 'ANTI_BOT', antiBot.message);
      } else {
        this.requestStop('error', errorCodeOf(error) ?? 'SESSION_FAILED', errorMessageOf(error));
      }
    }

    if (this.status === 'running') {
      // Defensive: a loop must only end through a recorded stop reason.
      this.requestStop('error', 'SESSION_UNFINISHED', 'Session loop ended without a stop reason');
    }
    await this.flushDone();
  }

  stop(reason: SocialSessionStopReason = 'user-stop'): void {
    this.requestStop(reason);
  }

  state(): SocialSessionState {
    return {
      status: this.status,
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
      ...(this.platform === undefined ? {} : { platform: this.platform }),
      posts: this.posts,
      comments: this.comments,
      steps: this.steps,
      commentSteps: this.commentSteps,
      ...(this.stopReason === undefined ? {} : { stopReason: this.stopReason }),
      paused: this.isPaused(),
      ...(this.errorCode === undefined ? {} : { errorCode: this.errorCode }),
      ...(this.message === undefined ? {} : { message: this.message }),
    };
  }

  private isPaused(): boolean {
    return this.scroll.isPaused?.() ?? false;
  }

  private requestStop(reason: SocialSessionStopReason, errorCode?: string, message?: string): void {
    if (this.status !== 'running') {
      return;
    }
    this.status = 'stopped';
    this.stopReason = reason;
    if (errorCode !== undefined) {
      this.errorCode = errorCode;
    }
    if (message !== undefined) {
      this.message = message.slice(0, MAX_WARNING_LENGTH);
    }
  }

  private checkNavigation(): void {
    if (this.currentPageUrl !== undefined) {
      this.observePageUrl(this.currentPageUrl());
    }
    if (this.navigationDetected()) {
      this.requestStop('navigation');
    }
  }

  private observePageUrl(value: unknown): void {
    const href = normalizePageUrl(value);
    if (href === undefined) {
      return;
    }
    this.startedPageUrl ??= href;
    this.lastPageUrl = href;
  }

  private navigationDetected(): boolean {
    return (
      this.startedPageUrl !== undefined &&
      this.lastPageUrl !== undefined &&
      this.startedPageUrl !== this.lastPageUrl
    );
  }

  private canExpandComments(): boolean {
    return this.expandComments !== undefined && this.commentSteps < this.caps.maxCommentSteps;
  }

  private capReached(): boolean {
    if (this.posts >= this.caps.maxPosts) {
      this.requestStop('posts-cap');
      return true;
    }
    if (this.comments >= this.caps.maxComments) {
      this.requestStop('comments-cap');
      return true;
    }
    return false;
  }

  private acceptPosts(input: readonly SocialCaptureRecord[] | undefined): number {
    if (!Array.isArray(input)) {
      return 0;
    }
    let added = 0;
    for (const candidate of input) {
      if (this.status !== 'running' || this.posts >= this.caps.maxPosts) {
        break;
      }
      const parsed = SocialCaptureRecordSchema.safeParse(candidate);
      if (!parsed.success) {
        continue;
      }
      const record = parsed.data;
      if (this.platform !== undefined && record.platform !== this.platform) {
        continue;
      }
      const key = `${record.platform}:${record.externalId}`;
      if (this.seenPosts.has(key)) {
        continue;
      }
      this.platform ??= record.platform;
      this.seenPosts.add(key);
      this.pendingPosts.push(record);
      this.posts += 1;
      added += 1;
    }
    return added;
  }

  private acceptComments(input: readonly SocialCaptureComment[] | undefined): number {
    if (!Array.isArray(input)) {
      return 0;
    }
    let added = 0;
    for (const candidate of input) {
      if (this.status !== 'running' || this.comments >= this.caps.maxComments) {
        break;
      }
      const parsed = SocialCaptureCommentSchema.safeParse(candidate);
      if (!parsed.success) {
        continue;
      }
      const comment = parsed.data;
      if (this.platform !== undefined && comment.platform !== this.platform) {
        continue;
      }
      const key = `${comment.platform}:${comment.externalId}`;
      if (this.seenComments.has(key)) {
        continue;
      }
      const postKey = `${comment.platform}:${comment.postExternalId}`;
      const perPost = this.commentsPerPost.get(postKey) ?? 0;
      if (perPost >= this.caps.maxCommentsPerPost) {
        continue;
      }
      this.platform ??= comment.platform;
      this.seenComments.add(key);
      this.commentsPerPost.set(postKey, perPost + 1);
      this.pendingComments.push(comment);
      this.comments += 1;
      added += 1;
    }
    return added;
  }

  private addWarnings(values: readonly string[] | undefined): void {
    if (!Array.isArray(values)) {
      return;
    }
    for (const value of values) {
      if (this.warnings.length >= MAX_WARNINGS) {
        return;
      }
      if (typeof value !== 'string' || value.length === 0) {
        continue;
      }
      const warning = value.slice(0, MAX_WARNING_LENGTH);
      if (this.warnings.includes(warning)) {
        continue;
      }
      this.warnings.push(warning);
    }
  }

  private async flushDone(): Promise<void> {
    if (this.flushed) {
      return;
    }
    this.flushed = true;

    const subject = this.subject;
    const sessionId = this.sessionId;
    if (subject === undefined || sessionId === undefined) {
      this.errorCode ??= 'NO_SESSION';
      return;
    }

    const platform =
      this.platform ?? this.pendingPosts[0]?.platform ?? this.pendingComments[0]?.platform;
    if (platform === undefined) {
      // A wire batch requires a platform; without one there is nothing valid to
      // send. The state still exposes the stop reason for the overlay.
      this.errorCode ??= 'NO_PLATFORM';
      return;
    }

    const payload: SocialCaptureBatchPayload = {
      batchId: this.createBatchId(),
      sessionId,
      platform,
      mode: 'session',
      batchIndex: this.batchIndex,
      records: this.pendingPosts,
      comments: this.pendingComments,
      done: true,
      warnings: this.warnings,
      capturedAt: this.now(),
      ...(this.capturedPageUrl === undefined ? {} : { pageUrl: this.capturedPageUrl }),
      progress: { posts: this.posts, comments: this.comments, pages: this.steps },
      session: {
        subject,
        ...(this.query === undefined ? {} : { query: this.query }),
      },
    };

    const parsed = SocialCaptureBatchPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      this.errorCode ??= 'INVALID_BATCH';
      this.message ??= issue === undefined ? 'Session batch failed validation' : issue.message;
      return;
    }

    try {
      await this.emit(parsed.data);
      this.batchIndex += 1;
    } catch (error) {
      this.errorCode ??= 'EMIT_FAILED';
      this.message ??= errorMessageOf(error);
    }
  }
}

/**
 * Creates one single-use session controller.
 *
 * The controller never starts itself, never navigates to a detail page, and
 * never retries an anti-bot or navigation stop. A second `start` is a no-op.
 */
export function createSocialSessionController(
  options: SocialSessionControllerOptions,
): SocialSessionController {
  return new SessionController(options);
}
