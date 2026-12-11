import {
  QuickRecordSchema,
  type AuthState,
  type CollectPlatform,
  type SessionCollectAckPayload,
  type SessionCollectPayload,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import type { TaskRecord } from '../storage/db';
import type { ResultStore } from '../storage/result-store';
import type { TaskStore } from '../storage/task-store';
import {
  applySessionAck,
  MAX_SESSION_BATCH_RECORDS,
  MAX_SESSION_SYNC_ATTEMPTS,
  pendingSessionBatches,
  sessionDonePayload,
} from './capture-session-replay';

export const SESSION_ID_PATTERN =
  /^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MAX_QUERY_LENGTH = 500;
const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 500;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

export function sessionPlatform(value: unknown): CollectPlatform | undefined {
  return value === 'etsy' || value === 'temu' ? value : undefined;
}

function assertPlatformUrl(platform: CollectPlatform, rawUrl: string): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AppError('INVALID_DATA', 'Session URL is not a valid absolute URL', {
      retryable: false,
    });
  }

  const host = url.hostname.toLowerCase();
  const apex = platform === 'etsy' ? 'etsy.com' : 'temu.com';
  if (url.protocol !== 'https:' || !(host === apex || host.endsWith(`.${apex}`))) {
    throw new AppError('INVALID_DATA', `Session URL does not belong to ${platform}`, {
      retryable: false,
    });
  }
}

function normalizeWarnings(warnings: readonly string[] | undefined): string[] {
  if (warnings === undefined) {
    return [];
  }
  return warnings
    .filter((warning): warning is string => typeof warning === 'string')
    .slice(0, MAX_WARNINGS)
    .map((warning) => warning.slice(0, MAX_WARNING_LENGTH));
}

type SessionRecord = SessionCollectPayload['records'][number];

function chunkRecords(records: readonly SessionRecord[]): SessionRecord[][] {
  const chunks: SessionRecord[][] = [];
  for (let index = 0; index < records.length; index += MAX_SESSION_BATCH_RECORDS) {
    chunks.push(records.slice(index, index + MAX_SESSION_BATCH_RECORDS));
  }
  return chunks;
}

export interface CaptureSessionServiceOptions {
  store: TaskStore;
  results: ResultStore;
  /** Delivers one persisted batch; the background decides if the desktop is ready. */
  send: (payload: SessionCollectPayload) => void;
  now?: () => string;
}

export interface StartSessionInput {
  sessionId: string;
  platform: CollectPlatform;
  query?: string | undefined;
  url: string;
  authState?: AuthState | undefined;
  sourceTabId?: number | undefined;
}

export interface AppendSessionInput {
  sessionId: string;
  platform: CollectPlatform;
  pageUrl: string;
  batchIndex: number;
  records: unknown[];
  extractedAt: string;
  /** Page-level login state at extraction time; never a credential. */
  authState?: AuthState | undefined;
  warnings?: string[] | undefined;
  completeness?: number | undefined;
  /** Empty batches are accepted only as an explicit done marker. */
  done?: boolean | undefined;
}

/**
 * Owns the lifecycle of one user-assisted capture session.
 *
 * A session is a regular `TaskRecord` with `kind: 'session'`, but it never
 * enters the TaskDispatcher queue: content-driven appends persist batches
 * directly and emit `collect.session` envelopes. Batches are written before
 * they are sent, so stopping or losing the desktop never loses captured rows.
 */
export class CaptureSessionService {
  private readonly now: () => string;

  constructor(private readonly options: CaptureSessionServiceOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async start(input: StartSessionInput): Promise<TaskRecord> {
    if (!isSessionId(input.sessionId)) {
      throw new AppError('INVALID_DATA', 'Session id must be session:<uuid>', {
        retryable: false,
      });
    }
    const platform = sessionPlatform(input.platform);
    if (platform === undefined) {
      throw new AppError('INVALID_DATA', 'Unsupported session platform', { retryable: false });
    }
    assertPlatformUrl(platform, input.url);

    const existing = await this.options.store.get(input.sessionId);
    if (existing !== undefined) {
      // A retried start must not resurrect a stopped session or reset counters.
      return existing;
    }

    const timestamp = this.now();
    const query = input.query?.trim().slice(0, MAX_QUERY_LENGTH);
    const task: TaskRecord = {
      taskId: input.sessionId,
      kind: 'session',
      status: 'running',
      name: query === undefined || query.length === 0 ? '手动采集' : `手动采集: ${query}`,
      platform,
      action: 'search',
      ...(query === undefined || query.length === 0 ? {} : { query }),
      url: input.url,
      recordsCollected: 0,
      resultCount: 0,
      ...(input.sourceTabId === undefined ? {} : { sourceTabId: input.sourceTabId }),
      ...(input.authState === undefined ? {} : { authState: input.authState }),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.options.store.put(task);
    return task;
  }

  async append(input: AppendSessionInput): Promise<TaskRecord | undefined> {
    const task = await this.options.store.get(input.sessionId);
    if (task === undefined || task.kind !== 'session' || task.status !== 'running') {
      return task;
    }

    const platform = sessionPlatform(input.platform);
    if (platform === undefined || task.platform !== platform) {
      throw new AppError('INVALID_DATA', 'Session batch platform does not match the session', {
        retryable: false,
      });
    }
    if (!Number.isInteger(input.batchIndex) || input.batchIndex < 0) {
      throw new AppError('INVALID_DATA', 'Session batchIndex must be a non-negative integer', {
        retryable: false,
      });
    }
    assertPlatformUrl(platform, input.pageUrl);

    // An empty batch is only valid as a done marker; `stop` owns that marker,
    // so an ordinary empty append is ignored instead of creating an empty row.
    if (input.records.length === 0) {
      if (input.done === true) {
        await this.stop(input.sessionId);
      }
      return this.options.store.get(input.sessionId);
    }

    const parsedRecords = QuickRecordSchema.array().safeParse(input.records);
    if (!parsedRecords.success) {
      throw new AppError('INVALID_DATA', 'Session batch contains an invalid record', {
        retryable: false,
      });
    }

    let sessionAuth = task.authState;
    if (sessionAuth === undefined && input.authState !== undefined) {
      // The first observed login state becomes the session's baseline.
      sessionAuth = input.authState;
      await this.options.store.update(input.sessionId, {
        authState: sessionAuth,
        updatedAt: this.now(),
      });
    } else if (
      sessionAuth !== undefined &&
      input.authState !== undefined &&
      sessionAuth !== input.authState
    ) {
      // A login/logout changes what the page renders; the two scopes must not
      // mix in one session. The done marker still closes the desktop task.
      await this.stop(input.sessionId, 'AUTH_STATE_CHANGED');
      return this.options.store.get(input.sessionId);
    }

    const warnings = normalizeWarnings(input.warnings);
    const completeness =
      input.completeness === undefined ? 1 : Math.min(1, Math.max(0, input.completeness));
    let batchIndex = input.batchIndex;

    for (const records of chunkRecords(parsedRecords.data)) {
      const current = await this.options.store.get(input.sessionId);
      if (current === undefined || current.status !== 'running') {
        break;
      }
      const synced = current.syncedBatchIndex ?? -1;
      const result = await this.options.results.ingest({
        taskId: input.sessionId,
        platform,
        pageUrl: input.pageUrl,
        records,
        extractedAt: input.extractedAt,
        pageIndex: batchIndex,
        chunkIndex: 0,
        warnings,
        ...(input.authState === undefined ? {} : { authState: input.authState }),
      });

      // A batch already acknowledged by the desktop is not resent; a pending
      // one is, because the desktop de-duplicates `(sessionId, batchIndex)`.
      if (batchIndex > synced) {
        this.options.send({
          sessionId: input.sessionId,
          platform,
          ...(current.query === undefined ? {} : { query: current.query }),
          pageUrl: input.pageUrl,
          batchIndex,
          records,
          extractedAt: input.extractedAt,
          ...(input.authState === undefined ? {} : { authState: input.authState }),
          warnings,
          completeness,
          done: false,
        });
      }

      if (result.task === undefined) {
        break;
      }
      batchIndex += 1;
    }

    return this.options.store.get(input.sessionId);
  }

  /**
   * Ends a session and emits exactly one final empty done marker.
   *
   * Calling stop twice is safe: the done marker index is derived from the
   * persisted rows, and it is only re-sent while still unacknowledged.
   */
  async stop(sessionId: string, errorCode?: string): Promise<TaskRecord | undefined> {
    const result = await this.options.store.mutate(sessionId, (current) => {
      if (current.kind !== 'session') {
        return null;
      }
      if (current.status !== 'running') {
        return current;
      }
      return {
        ...current,
        status: 'completed',
        ...(errorCode === undefined ? {} : { errorCode }),
        updatedAt: this.now(),
      };
    });

    const task = result.record;
    if (task === undefined) {
      return undefined;
    }

    const done = sessionDonePayload(
      task,
      await this.options.results.listByTask(sessionId),
      this.now,
    );
    if (done !== undefined) {
      this.options.send(done);
    }
    return task;
  }

  async pending(sessionId: string): Promise<SessionCollectPayload[]> {
    const task = await this.options.store.get(sessionId);
    if (task === undefined || task.kind !== 'session') {
      return [];
    }
    return pendingSessionBatches(task, await this.options.results.listByTask(sessionId), this.now);
  }

  async handleAck(ack: SessionCollectAckPayload): Promise<TaskRecord | undefined> {
    return applySessionAck(this.options.store, ack, this.now);
  }
}

export { MAX_SESSION_BATCH_RECORDS, MAX_SESSION_SYNC_ATTEMPTS };
