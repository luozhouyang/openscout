import { COLLECT_PLATFORMS, type AuthState, type CollectPlatform } from '@product-scout/contracts';

import type { ExtractionResult } from '@product-scout/contracts';
import {
  INTERNAL_MESSAGE_TYPE,
  type InternalResponse,
  type SessionAppendRequest,
  type SessionStartRequest,
  type SessionStopRequest,
  type SessionRetrySyncRequest,
} from '../../../messaging/internal.ts';
import { recordIdentity } from '../../../execution/page-runtime.ts';
import { SessionCollector } from './session-collector.ts';

export type SessionCaptureRequest =
  | SessionStartRequest
  | SessionAppendRequest
  | SessionStopRequest
  | SessionRetrySyncRequest;

export interface SessionCaptureDetection {
  platform: string;
  pageType: string;
  authState?: AuthState | undefined;
}

export interface SessionCaptureState {
  active: boolean;
  count: number;
  sessionId?: string | undefined;
  /** Stable code for the overlay; a warning never ends the session. */
  errorCode?: string | undefined;
  message?: string | undefined;
}

export interface SessionCaptureControllerOptions {
  document: Document;
  send: (request: SessionCaptureRequest) => Promise<InternalResponse>;
  /** Re-runs the current search adapter; must not scroll or navigate. */
  extract: () => Promise<ExtractionResult<unknown>>;
  detect: () => SessionCaptureDetection | undefined;
  resolveTarget?: (() => Node | null) | undefined;
  onState?: ((state: SessionCaptureState) => void) | undefined;
  now?: (() => string) | undefined;
  createSessionId?: (() => string) | undefined;
  debounceMs?: number | undefined;
  maxBatchSize?: number | undefined;
  /** Delays between attempts to persist one batch; length + 1 attempts. */
  appendRetryDelaysMs?: number[] | undefined;
}

type SessionPhase = 'idle' | 'starting' | 'active' | 'stopping';

interface BatchContext {
  pageUrl: string;
  authState?: AuthState | undefined;
}

const MAX_BATCH = 100;
const DEFAULT_RETRY_DELAYS_MS = [200, 500, 1_000];
const PLATFORM_SET: ReadonlySet<string> = new Set(COLLECT_PLATFORMS);

function queryFromUrl(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    const query =
      url.searchParams.get('q') ??
      url.searchParams.get('search_query') ??
      url.searchParams.get('search_key') ??
      url.searchParams.get('_nkw') ??
      url.searchParams.get('k');
    const trimmed = query?.trim().slice(0, 500);
    return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
  } catch {
    return undefined;
  }
}

function sessionPlatform(value: string): CollectPlatform | undefined {
  return PLATFORM_SET.has(value) ? (value as CollectPlatform) : undefined;
}

function isConcreteAuthState(authState: AuthState | undefined): boolean {
  return authState === 'authenticated' || authState === 'anonymous';
}

/** `unknown` is transient and must never count as a scope change. */
function authScopeChanged(
  initial: AuthState | undefined,
  observed: AuthState | undefined,
): boolean {
  return isConcreteAuthState(initial) && isConcreteAuthState(observed) && initial !== observed;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Content-script lifecycle for one user-assisted capture session.
 *
 * It owns the session id, batch numbering, the append queue and a single
 * start/stop state machine. The controller is deliberately independent of the
 * task engine's `activeController`: starting or stopping a session never
 * pauses, resumes or cancels a background task.
 */
export class SessionCaptureController {
  private readonly now: () => string;
  private readonly createSessionId: () => string;
  private readonly retryDelaysMs: number[];
  private collector: SessionCollector<unknown> | null = null;
  private sessionId: string | undefined;
  private platform: CollectPlatform = 'etsy';
  private phase: SessionPhase = 'idle';
  private startPromise: Promise<boolean> | null = null;
  private stopPromise: Promise<void> | null = null;
  private stopRequested = false;
  private batchIndex = 0;
  private count = 0;
  private chain: Promise<void> = Promise.resolve();
  private startedAuthState: AuthState | undefined;
  private batchContext: BatchContext | undefined;
  private lastWarnings: string[] = [];
  private lastCompleteness = 1;

  constructor(private readonly options: SessionCaptureControllerOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.createSessionId = options.createSessionId ?? (() => `session:${crypto.randomUUID()}`);
    this.retryDelaysMs = options.appendRetryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  }

  get active(): boolean {
    return this.phase === 'active';
  }

  get collected(): number {
    return this.count;
  }

  async start(): Promise<boolean> {
    if (this.phase !== 'idle') {
      return false;
    }

    this.phase = 'starting';
    this.stopRequested = false;
    const run = this.beginStart();
    this.startPromise = run;
    try {
      return await run;
    } finally {
      this.startPromise = null;
    }
  }

  private async beginStart(): Promise<boolean> {
    const detection = this.options.detect();
    const platform = detection === undefined ? undefined : sessionPlatform(detection.platform);
    if (detection === undefined || detection.pageType !== 'search' || platform === undefined) {
      this.phase = 'idle';
      this.emit({
        active: false,
        count: this.count,
        errorCode: 'SESSION_UNSUPPORTED_PAGE',
        message: 'Session capture requires a supported search results page',
      });
      return false;
    }

    const sessionId = this.createSessionId();
    const query = queryFromUrl(this.options.document.URL);
    const request: SessionStartRequest = {
      type: INTERNAL_MESSAGE_TYPE,
      action: 'session.start',
      sessionId,
      platform,
      url: this.options.document.URL,
      ...(query === undefined ? {} : { query }),
      ...(detection.authState === undefined ? {} : { authState: detection.authState }),
    };
    const response = await this.options.send(request);
    if (!response.ok) {
      this.phase = 'idle';
      this.emit({
        active: false,
        count: this.count,
        errorCode: 'SESSION_START_FAILED',
        message: response.error,
      });
      return false;
    }

    // The page may have navigated while the start round-trip was in flight.
    const current = this.options.detect();
    if (
      current === undefined ||
      current.pageType !== 'search' ||
      sessionPlatform(current.platform) !== platform
    ) {
      await this.options.send({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'session.stop',
        sessionId,
      });
      this.phase = 'idle';
      this.emit({
        active: false,
        count: this.count,
        errorCode: 'SESSION_UNSUPPORTED_PAGE',
        message: 'The page changed before the session could start',
      });
      return false;
    }

    this.sessionId = sessionId;
    this.platform = platform;
    this.batchIndex = 0;
    this.count = 0;
    this.chain = Promise.resolve();
    this.batchContext = undefined;
    this.startedAuthState = current.authState ?? detection.authState;
    this.phase = 'active';

    this.collector = new SessionCollector<unknown>({
      document: this.options.document,
      ...(this.options.resolveTarget === undefined
        ? {}
        : { resolveTarget: this.options.resolveTarget }),
      extract: async () => {
        const result = await this.options.extract();
        // Sample scope at extraction time; a later append must not relabel
        // records after the page changed login state.
        const observed = this.options.detect();
        this.batchContext = {
          pageUrl: this.options.document.URL,
          ...(observed?.authState === undefined ? {} : { authState: observed.authState }),
        };
        this.lastWarnings = result.warnings.slice(0, 50);
        this.lastCompleteness = result.completeness;
        return result;
      },
      keyOf: (record) => recordIdentity(record),
      onBatch: (records) => {
        this.enqueue(records, this.batchContext ?? { pageUrl: this.options.document.URL });
      },
      onError: (error) => {
        this.emit({
          active: this.phase === 'active',
          count: this.count,
          ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
          message: error instanceof Error ? error.message : String(error),
        });
      },
      ...(this.options.debounceMs === undefined ? {} : { debounceMs: this.options.debounceMs }),
      maxBatchSize: this.options.maxBatchSize ?? MAX_BATCH,
    });
    this.collector.start();

    this.emit({ active: true, count: 0, sessionId });
    return true;
  }

  /** Stops observation, flushes queued appends, then sends the done marker. */
  async stop(errorCode?: string): Promise<void> {
    if (this.phase === 'stopping') {
      await this.stopPromise;
      return;
    }
    if (this.phase === 'idle') {
      return;
    }

    this.stopRequested = true;
    if (this.phase === 'starting') {
      await this.startPromise;
      if (!this.phaseIs('active')) {
        return;
      }
    }
    if (!this.phaseIs('active')) {
      return;
    }

    this.phase = 'stopping';
    const run = this.finishStop(errorCode);
    this.stopPromise = run;
    try {
      await run;
    } finally {
      this.stopPromise = null;
    }
  }

  private async finishStop(errorCode?: string): Promise<void> {
    this.collector?.stop();
    this.collector = null;

    await this.chain.catch(() => undefined);

    const sessionId = this.sessionId;
    this.sessionId = undefined;
    if (sessionId !== undefined) {
      const response = await this.options.send({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'session.stop',
        sessionId,
        ...(errorCode === undefined ? {} : { errorCode }),
      });
      if (!response.ok) {
        this.phase = 'idle';
        this.stopRequested = false;
        this.emit({
          active: false,
          count: this.count,
          errorCode: 'SESSION_STOP_FAILED',
          message: response.error,
        });
        return;
      }
    }

    this.phase = 'idle';
    this.stopRequested = false;
    this.emit({
      active: false,
      count: this.count,
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  }

  collectNow(): Promise<void> {
    if (this.phase !== 'active') {
      return Promise.resolve();
    }
    return this.collector?.collectNow() ?? Promise.resolve();
  }

  /** Terminal local failure: stop observation and surface it to the overlay. */
  private abort(errorCode: string, message: string): void {
    this.phase = 'idle';
    this.stopRequested = false;
    this.collector?.stop();
    this.collector = null;
    this.sessionId = undefined;
    this.emit({ active: false, count: this.count, errorCode, message });
  }

  private enqueue(records: readonly unknown[], context: BatchContext): void {
    if (this.phase !== 'active' || this.sessionId === undefined) {
      return;
    }
    const sessionId = this.sessionId;
    const size = Math.max(1, Math.min(MAX_BATCH, this.options.maxBatchSize ?? MAX_BATCH));
    for (let index = 0; index < records.length; index += size) {
      const batch = records.slice(index, index + size);
      this.chain = this.chain
        .then(() => this.appendBatch(batch, sessionId, context))
        .catch((error: unknown) => {
          this.emit({
            active: this.phase === 'active',
            count: this.count,
            ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
            message: error instanceof Error ? error.message : String(error),
          });
        });
    }
  }

  private async appendBatch(
    records: readonly unknown[],
    sessionId: string,
    context: BatchContext,
  ): Promise<void> {
    // Batches queued before stop still flush; the session id equality rejects
    // anything enqueued for a previous (already stopped) session.
    if (this.sessionId !== sessionId) {
      return;
    }

    if (authScopeChanged(this.startedAuthState, context.authState)) {
      // Login/logout changes the visible scope; the background enforces the
      // same check, but stopping here avoids a pointless append round-trip.
      // Detach the stop from this append: `stop` awaits the append queue,
      // which includes this task, so awaiting it here would deadlock.
      void this.stop('AUTH_STATE_CHANGED');
      return;
    }

    const batchIndex = this.batchIndex;
    const request: SessionAppendRequest = {
      type: INTERNAL_MESSAGE_TYPE,
      action: 'session.append',
      sessionId,
      platform: this.platform,
      pageUrl: context.pageUrl,
      batchIndex,
      records: [...records],
      extractedAt: this.now(),
      ...(context.authState === undefined ? {} : { authState: context.authState }),
      warnings: this.lastWarnings,
      completeness: this.lastCompleteness,
    };

    let lastError: string | undefined;
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt += 1) {
      if (this.sessionId !== sessionId) {
        return;
      }

      const response = await this.options.send({ ...request });
      if (response.ok) {
        if (this.sessionId !== sessionId) {
          return;
        }
        // The index advances only after the background persisted the batch;
        // a retry reuses the same index and the ResultStore upsert is
        // idempotent.
        this.batchIndex = batchIndex + 1;
        this.count += records.length;
        this.emit({ active: true, count: this.count, sessionId });
        return;
      }

      const code = response.code;
      if (code === 'SESSION_NOT_RUNNING' || code === 'AUTH_STATE_CHANGED') {
        this.abort(code, response.error);
        return;
      }

      lastError = response.error;
      const wait = this.retryDelaysMs[attempt];
      if (wait !== undefined && attempt < this.retryDelaysMs.length) {
        await delay(wait);
      }
    }

    this.abort(
      'SESSION_APPEND_FAILED',
      lastError ?? 'Session batch could not be persisted; capture stopped',
    );
  }

  private phaseIs(phase: SessionPhase): boolean {
    return this.phase === phase;
  }

  private emit(state: SessionCaptureState): void {
    this.options.onState?.(state);
  }
}
