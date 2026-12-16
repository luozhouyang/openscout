import {
  IsoDateSchema,
  QuickRecordSchema,
  buildSearchUrl,
  type AuthState,
  type CollectPlatform,
  type SessionCollectAckPayload,
  type SessionCollectPayload,
} from '@product-scout/contracts';
import { AppError, canonicalizeUrl } from '@product-scout/shared';

import type { TaskRecord } from '../../host/storage/db.ts';
import type { ResultStore } from '../../host/storage/result-store.ts';
import type { TaskStore } from '../../host/storage/task-store.ts';
import {
  applySessionAck,
  clearSessionSyncPause,
  isBatchAcknowledged,
  MAX_SESSION_BATCH_RECORDS,
  pendingSessionBatches,
  sessionDonePayload,
  sessionPlatform,
} from './capture-session-replay.ts';

export const SESSION_ID_PATTERN =
  /^session:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MAX_QUERY_LENGTH = 500;
const MAX_WARNINGS = 50;
const MAX_WARNING_LENGTH = 500;

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID_PATTERN.test(value);
}

export { sessionPlatform };

function platformApex(platform: CollectPlatform): string {
  const host = new URL(buildSearchUrl(platform, 'probe')).hostname.toLowerCase();
  return host.startsWith('www.') ? host.slice(4) : host;
}

const SESSION_TRACKING_PARAMS = new Set(['gclid', 'fbclid', 'ref', 'referrer', 'mc_cid', 'mc_eid']);

function stripSessionTracking(url: URL): void {
  for (const key of Array.from(url.searchParams.keys())) {
    const lower = key.toLowerCase();
    if (
      SESSION_TRACKING_PARAMS.has(lower) ||
      lower.startsWith('utm_') ||
      lower.startsWith('ref_') ||
      lower.startsWith('_x_')
    ) {
      url.searchParams.delete(key);
    }
  }
}

/** Validates the platform host and strips tracking parameters before storage. */
function canonicalPlatformUrl(platform: CollectPlatform, rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(canonicalizeUrl(rawUrl));
    stripSessionTracking(url);
  } catch {
    throw new AppError('INVALID_DATA', 'Session URL is not a valid absolute URL', {
      retryable: false,
    });
  }

  const apex = platformApex(platform);
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== 'https:' ||
    host.endsWith('.') ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    !(host === apex || host.endsWith(`.${apex}`))
  ) {
    throw new AppError('INVALID_DATA', `Session URL does not belong to ${platform}`, {
      retryable: false,
    });
  }
  return url.toString();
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

/**
 * `unknown` is a transient observation, not a scope. Only a concrete
 * authenticated ↔ anonymous flip ends the session.
 */
function authScopeChanged(
  initial: AuthState | undefined,
  observed: AuthState | undefined,
): boolean {
  return (
    initial !== undefined &&
    observed !== undefined &&
    initial !== 'unknown' &&
    observed !== 'unknown' &&
    initial !== observed
  );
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

export interface AppendSessionSuccess {
  ok: true;
  task: TaskRecord;
  /** Records this call persisted; used by the content controller's counter. */
  persistedRecords: number;
}

export interface AppendSessionFailure {
  ok: false;
  code: 'SESSION_NOT_RUNNING' | 'AUTH_STATE_CHANGED';
  message: string;
  task?: TaskRecord | undefined;
  persistedRecords?: number | undefined;
}

export type AppendSessionOutcome = AppendSessionSuccess | AppendSessionFailure;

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
    const url = canonicalPlatformUrl(platform, input.url);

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
      url,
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

  async append(input: AppendSessionInput): Promise<AppendSessionOutcome> {
    const task = await this.options.store.get(input.sessionId);
    if (task === undefined || task.kind !== 'session') {
      return { ok: false, code: 'SESSION_NOT_RUNNING', message: 'Session does not exist' };
    }
    if (task.status !== 'running') {
      return {
        ok: false,
        code: 'SESSION_NOT_RUNNING',
        message: `Session is ${task.status}, not running`,
        task,
      };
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
    if (!IsoDateSchema.safeParse(input.extractedAt).success) {
      throw new AppError('INVALID_DATA', 'Session batch extractedAt must be an ISO date', {
        retryable: false,
      });
    }
    const pageUrl = canonicalPlatformUrl(platform, input.pageUrl);

    // An empty batch is only valid as a done marker; `stop` owns that marker,
    // so an ordinary empty append is ignored instead of creating an empty row.
    if (input.records.length === 0) {
      if (input.done === true) {
        const stopped = await this.stop(input.sessionId);
        return stopped === undefined
          ? { ok: false, code: 'SESSION_NOT_RUNNING', message: 'Session does not exist' }
          : { ok: true, task: stopped, persistedRecords: 0 };
      }
      return { ok: true, task, persistedRecords: 0 };
    }

    const parsedRecords = QuickRecordSchema.array().safeParse(input.records);
    if (!parsedRecords.success) {
      throw new AppError('INVALID_DATA', 'Session batch contains an invalid record', {
        retryable: false,
      });
    }

    let sessionAuth = task.authState;
    const observedAuth = input.authState;
    if (authScopeChanged(sessionAuth, observedAuth)) {
      // A login/logout changes what the page renders; the two scopes must not
      // mix in one session. The done marker still closes the desktop task.
      const stopped = await this.stop(input.sessionId, 'AUTH_STATE_CHANGED');
      return {
        ok: false,
        code: 'AUTH_STATE_CHANGED',
        message: 'Page login state changed; session stopped',
        ...(stopped === undefined ? {} : { task: stopped }),
      };
    }
    if (
      (sessionAuth === undefined || sessionAuth === 'unknown') &&
      observedAuth !== undefined &&
      observedAuth !== 'unknown'
    ) {
      // Unknown is provisional: the first concrete scope becomes the baseline.
      sessionAuth = observedAuth;
      await this.options.store.update(input.sessionId, {
        authState: sessionAuth,
        updatedAt: this.now(),
      });
    }

    const batchAuth = observedAuth ?? sessionAuth;
    const warnings = normalizeWarnings(input.warnings);
    const completeness =
      input.completeness === undefined ? 1 : Math.min(1, Math.max(0, input.completeness));
    let batchIndex = input.batchIndex;
    let persistedRecords = 0;

    for (const records of chunkRecords(parsedRecords.data)) {
      const current = await this.options.store.get(input.sessionId);
      if (current === undefined || current.status !== 'running') {
        return {
          ok: false,
          code: 'SESSION_NOT_RUNNING',
          message: 'Session stopped while the batch was being persisted',
          ...(current === undefined ? {} : { task: current }),
          persistedRecords,
        };
      }

      const result = await this.options.results.ingest({
        taskId: input.sessionId,
        platform,
        pageUrl,
        records,
        extractedAt: input.extractedAt,
        pageIndex: batchIndex,
        chunkIndex: 0,
        warnings,
        ...(batchAuth === undefined ? {} : { authState: batchAuth }),
      });

      // A batch already acknowledged by the desktop is not resent; a pending
      // one is, because the desktop de-duplicates `(sessionId, batchIndex)`.
      if (!isBatchAcknowledged(current, batchIndex)) {
        this.options.send({
          sessionId: input.sessionId,
          platform,
          ...(current.query === undefined ? {} : { query: current.query }),
          pageUrl,
          batchIndex,
          records,
          extractedAt: input.extractedAt,
          ...(batchAuth === undefined ? {} : { authState: batchAuth }),
          warnings,
          completeness,
          done: false,
        });
      }

      if (result.task === undefined) {
        return {
          ok: false,
          code: 'SESSION_NOT_RUNNING',
          message: 'Session disappeared while the batch was being persisted',
          persistedRecords,
        };
      }
      persistedRecords += records.length;
      batchIndex += 1;
    }

    const latest = await this.options.store.get(input.sessionId);
    return {
      ok: true,
      task: latest ?? task,
      persistedRecords,
    };
  }

  /**
   * Ends a session and emits its final empty done marker.
   *
   * The done index is persisted before the marker is sent. Calling stop again
   * before the ack re-sends the same idempotent marker; after the ack it is a
   * no-op.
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

    let task = result.record;
    if (task === undefined) {
      return undefined;
    }

    const taskResults = await this.options.results.listByTask(sessionId);
    const done = sessionDonePayload(task, taskResults, this.now);
    if (done === undefined) {
      return task;
    }

    if (task.doneBatchIndex !== done.batchIndex) {
      task =
        (await this.options.store.update(sessionId, {
          doneBatchIndex: done.batchIndex,
          updatedAt: this.now(),
        })) ?? task;
    }
    this.options.send(done);
    return task;
  }

  /**
   * Completes running sessions owned by a closed tab.
   *
   * A worker bootstrap deliberately leaves live sessions alone (content may
   * still be capturing); this reconciliation is only for a definitive tab
   * removal, and unknown tab ids are ignored.
   */
  async handleSourceTabClosed(tabId: number): Promise<TaskRecord[]> {
    if (!Number.isInteger(tabId) || tabId < 0) {
      return [];
    }
    const running = (await this.options.store.list()).filter(
      (task) => task.kind === 'session' && task.status === 'running' && task.sourceTabId === tabId,
    );

    const stopped: TaskRecord[] = [];
    for (const task of running) {
      const record = await this.stop(task.taskId, 'INTERRUPTED');
      if (record !== undefined) {
        stopped.push(record);
      }
    }
    return stopped;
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

  async retrySync(sessionId: string): Promise<TaskRecord | undefined> {
    return clearSessionSyncPause(this.options.store, sessionId, this.now);
  }
}

export { MAX_SESSION_BATCH_RECORDS };
