import type { AuthState, CollectPlatform } from '@product-scout/contracts';

import type { ExtractionResult } from '../adapters/base/adapter';
import {
  INTERNAL_MESSAGE_TYPE,
  type InternalResponse,
  type SessionAppendRequest,
  type SessionStartRequest,
  type SessionStopRequest,
} from '../messaging/internal';
import { recordIdentity } from '../task-engine/page-runtime';
import { SessionCollector } from './session-collector';

export type SessionCaptureRequest = SessionStartRequest | SessionAppendRequest | SessionStopRequest;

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
}

const MAX_BATCH = 100;

function queryFromUrl(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    const query =
      url.searchParams.get('q') ??
      url.searchParams.get('search_query') ??
      url.searchParams.get('_nkw');
    const trimmed = query?.trim().slice(0, 500);
    return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
  } catch {
    return undefined;
  }
}

function sessionPlatform(value: string): CollectPlatform | undefined {
  return value === 'etsy' || value === 'temu' ? value : undefined;
}

/**
 * Content-script lifecycle for one user-assisted capture session.
 *
 * It owns the session id, batch numbering and the append queue, and it turns
 * a supported search page into an active SessionCollector. The controller is
 * deliberately independent of the task engine's `activeController`: starting
 * or stopping a session never pauses, resumes or cancels a background task.
 */
export class SessionCaptureController {
  private readonly now: () => string;
  private readonly createSessionId: () => string;
  private collector: SessionCollector<unknown> | null = null;
  private sessionId: string | undefined;
  private platform: CollectPlatform = 'etsy';
  private running = false;
  private batchIndex = 0;
  private count = 0;
  private chain: Promise<void> = Promise.resolve();
  private startedAuthState: AuthState | undefined;
  private lastWarnings: string[] = [];
  private lastCompleteness = 1;

  constructor(private readonly options: SessionCaptureControllerOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.createSessionId = options.createSessionId ?? (() => `session:${crypto.randomUUID()}`);
  }

  get active(): boolean {
    return this.running;
  }

  get collected(): number {
    return this.count;
  }

  async start(): Promise<boolean> {
    if (this.running) {
      return false;
    }

    const detection = this.options.detect();
    const platform = detection === undefined ? undefined : sessionPlatform(detection.platform);
    if (detection === undefined || detection.pageType !== 'search' || platform === undefined) {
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
      this.emit({
        active: false,
        count: this.count,
        errorCode: 'SESSION_START_FAILED',
        message: response.error,
      });
      return false;
    }

    this.sessionId = sessionId;
    this.platform = platform;
    this.batchIndex = 0;
    this.count = 0;
    this.chain = Promise.resolve();
    this.startedAuthState = detection.authState;
    this.running = true;

    this.collector = new SessionCollector<unknown>({
      document: this.options.document,
      ...(this.options.resolveTarget === undefined
        ? {}
        : { resolveTarget: this.options.resolveTarget }),
      extract: async () => {
        const result = await this.options.extract();
        this.lastWarnings = result.warnings.slice(0, 50);
        this.lastCompleteness = result.completeness;
        return result;
      },
      keyOf: (record) => recordIdentity(record),
      onBatch: (records) => {
        this.enqueue(records);
      },
      onError: (error) => {
        this.emit({
          active: true,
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
    if (!this.running) {
      return;
    }
    this.running = false;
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
        this.emit({
          active: false,
          count: this.count,
          message: response.error,
        });
        return;
      }
    }

    this.emit({
      active: false,
      count: this.count,
      ...(errorCode === undefined ? {} : { errorCode }),
    });
  }

  collectNow(): Promise<void> {
    return this.collector?.collectNow() ?? Promise.resolve();
  }

  private enqueue(records: readonly unknown[]): void {
    if (!this.running || this.sessionId === undefined) {
      return;
    }
    const sessionId = this.sessionId;
    const size = Math.max(1, Math.min(MAX_BATCH, this.options.maxBatchSize ?? MAX_BATCH));
    for (let index = 0; index < records.length; index += size) {
      const batch = records.slice(index, index + size);
      this.chain = this.chain
        .then(() => this.appendBatch(batch, sessionId))
        .catch((error: unknown) => {
          this.emit({
            active: true,
            count: this.count,
            ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
            message: error instanceof Error ? error.message : String(error),
          });
        });
    }
  }

  private async appendBatch(records: readonly unknown[], sessionId: string): Promise<void> {
    // Batches queued before stop still flush; the session id equality rejects
    // anything enqueued for a previous (already stopped) session.
    if (this.sessionId !== sessionId) {
      return;
    }

    const detection = this.options.detect();
    const authState = detection?.authState;
    if (
      this.startedAuthState !== undefined &&
      authState !== undefined &&
      authState !== this.startedAuthState
    ) {
      // Login/logout changes the visible scope; the background enforces the
      // same check, but stopping here avoids a pointless append round-trip.
      // Detach the stop from this append: `stop` awaits the append queue,
      // which includes this task, so awaiting it here would deadlock.
      void this.stop('AUTH_STATE_CHANGED');
      return;
    }

    const batchIndex = this.batchIndex;
    this.batchIndex += 1;
    const response = await this.options.send({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'session.append',
      sessionId,
      platform: this.platform,
      pageUrl: this.options.document.URL,
      batchIndex,
      records: [...records],
      extractedAt: this.now(),
      ...(authState === undefined ? {} : { authState }),
      warnings: this.lastWarnings,
      completeness: this.lastCompleteness,
    });

    if (!response.ok) {
      this.emit({
        active: true,
        count: this.count,
        sessionId,
        message: response.error,
      });
      return;
    }

    this.count += records.length;
    this.emit({ active: true, count: this.count, sessionId });
  }

  private emit(state: SessionCaptureState): void {
    this.options.onState?.(state);
  }
}
