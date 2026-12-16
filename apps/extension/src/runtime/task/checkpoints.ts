import type { CheckpointRecord } from '../../host/storage/db.ts';
import type { CheckpointStore } from '../../host/storage/checkpoint-store.ts';

/** Prefix used by the built-in page cursor: `page:3`. */
export const PAGE_CHECKPOINT_PREFIX = 'page:';

/** Terminal cursor: no further page exists for this task. */
export const DONE_CHECKPOINT_SUFFIX = ':done';

/** Pagination decision produced by one extracted page. */
export interface PageDecision {
  pageIndex: number;
  /** True when this was the last page and the task may complete. */
  done: boolean;
  nextCheckpoint?: string | undefined;
  nextUrl?: string | undefined;
  pageUrl?: string | undefined;
}

/** Structured view of a task's resume point. */
export interface TaskCheckpoint {
  taskId: string;
  /** Index of the next page to collect. Committed pages are strictly below it. */
  pageIndex: number;
  /** Opaque cursor handed back to the adapter on the next page. */
  cursor?: string | undefined;
  url?: string | undefined;
  /** True when the last extracted page decided there is no next page. */
  done: boolean;
  /** Decision written before ingestion, trusted only when its chunk exists. */
  decision?: PageDecision | undefined;
  updatedAt: string;
}

export interface CommitPageOptions {
  /** Cursor for the committed page. Defaults to `page:<pageIndex>`. */
  cursor?: string | undefined;
  url?: string | undefined;
  data?: unknown;
  updatedAt?: string | undefined;
}

/** Builds the canonical cursor for a page index. */
export function encodePageCheckpoint(pageIndex: number): string {
  const normalized = Number.isFinite(pageIndex) ? Math.max(0, Math.trunc(pageIndex)) : 0;
  return `${PAGE_CHECKPOINT_PREFIX}${normalized}`;
}

/** Cursor for a task whose last page reported that pagination ended. */
export function encodeDoneCheckpoint(pageIndex: number): string {
  return `${encodePageCheckpoint(pageIndex)}${DONE_CHECKPOINT_SUFFIX}`;
}

/** True for the terminal `page:<n>:done` cursor. */
export function isDoneCheckpoint(cursor: string | undefined): boolean {
  return cursor !== undefined && /^page:\d+:done$/i.test(cursor.trim());
}

/**
 * Reads a page index from a checkpoint cursor.
 *
 * Adapters may return an opaque cursor (for example an API token); those keep
 * their `pageIndex` field from the checkpoint record. Only the canonical
 * `page:<n>` / `page-<n>` forms are parsed here. A done cursor deliberately
 * does not parse into a page number.
 */
export function parsePageCheckpoint(cursor: string | undefined): number | undefined {
  if (cursor === undefined || isDoneCheckpoint(cursor)) {
    return undefined;
  }

  const match = /^(?:page[:/-])?(\d+)$/i.exec(cursor.trim());
  if (match === null) {
    return undefined;
  }
  const value = Number.parseInt(match[1] ?? '', 10);
  return Number.isFinite(value) ? value : undefined;
}

function pageIndexOf(record: CheckpointRecord | undefined): number | undefined {
  if (record === undefined) {
    return undefined;
  }
  return record.pageIndex ?? parsePageCheckpoint(record.cursor);
}

function recordData(record: CheckpointRecord | undefined): Record<string, unknown> | undefined {
  const data = record?.data;
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : undefined;
}

function parseDecision(data: Record<string, unknown> | undefined): PageDecision | undefined {
  const value = data?.['decision'];
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const pageIndex = record['pageIndex'];
  if (typeof pageIndex !== 'number' || !Number.isFinite(pageIndex)) {
    return undefined;
  }

  return {
    pageIndex,
    done: record['done'] === true,
    ...(typeof record['nextCheckpoint'] === 'string'
      ? { nextCheckpoint: record['nextCheckpoint'] }
      : {}),
    ...(typeof record['nextUrl'] === 'string' ? { nextUrl: record['nextUrl'] } : {}),
    ...(typeof record['pageUrl'] === 'string' ? { pageUrl: record['pageUrl'] } : {}),
  };
}

/**
 * Monotonic checkpoint writer.
 *
 * A checkpoint points at the next page to collect. Commits only move forward,
 * so replays, retries and out-of-order page completions can never make the
 * task collect a page twice. A page's pagination decision is written before
 * its chunk is ingested; the decision is trusted on resume only when that
 * page's chunk exists, which makes the result/decision pair crash-safe without
 * pretending the two IndexedDB stores share one transaction.
 */
export class CheckpointManager {
  constructor(
    private readonly store: CheckpointStore,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /** Resolves the furthest known resume point between the DB and the task row. */
  async read(taskId: string, fallbackCursor?: string): Promise<TaskCheckpoint> {
    const record = await this.store.get(taskId);
    const recordPage = pageIndexOf(record);
    const fallbackPage = parsePageCheckpoint(fallbackCursor);
    const fallbackDone = isDoneCheckpoint(fallbackCursor);

    let pageIndex = 0;
    let cursor = fallbackCursor;
    let done = fallbackDone;
    let decision = parseDecision(recordData(record));
    if (recordPage !== undefined && (fallbackPage === undefined || recordPage >= fallbackPage)) {
      pageIndex = recordPage;
      cursor = record?.cursor ?? fallbackCursor;
      done = recordData(record)?.['done'] === true || isDoneCheckpoint(record?.cursor);
    } else if (fallbackPage !== undefined) {
      pageIndex = fallbackPage;
      cursor = fallbackCursor;
      done = false;
    } else if (record !== undefined) {
      pageIndex = recordPage ?? 0;
      cursor = record?.cursor ?? fallbackCursor;
      done = recordData(record)?.['done'] === true || isDoneCheckpoint(record?.cursor);
    }

    if (!done) {
      // A stale decision belongs to an earlier page and must not be applied.
      decision = decision !== undefined && decision.pageIndex === pageIndex ? decision : undefined;
    }

    return {
      taskId,
      pageIndex,
      done,
      updatedAt: record?.updatedAt ?? this.now(),
      ...(cursor === undefined ? {} : { cursor }),
      ...(record?.url === undefined ? {} : { url: record.url }),
      ...(decision === undefined ? {} : { decision }),
    };
  }

  /** Records that a page is about to be collected without moving backwards. */
  async beginPage(
    taskId: string,
    pageIndex: number,
    options: CommitPageOptions = {},
  ): Promise<TaskCheckpoint> {
    return this.commitPage(taskId, pageIndex, options);
  }

  /**
   * Persists the decision for a page before its chunk is ingested.
   *
   * The checkpoint still points at the same page. `read()` exposes the
   * decision, and the runner applies it only after confirming the page chunk
   * exists; otherwise it re-extracts the same page safely.
   */
  async saveDecision(
    taskId: string,
    pageIndex: number,
    decision: PageDecision,
    options: CommitPageOptions = {},
  ): Promise<void> {
    const current = await this.read(taskId);
    if (current.pageIndex > pageIndex) {
      return;
    }

    const updatedAt = options.updatedAt ?? this.now();
    const cursor = options.cursor ?? current.cursor ?? encodePageCheckpoint(pageIndex);
    const record: CheckpointRecord = {
      taskId,
      updatedAt,
      pageIndex,
      cursor,
      data: { decision },
      ...(options.url === undefined ? {} : { url: options.url }),
    };
    await this.store.save(record);
  }

  /**
   * Commits a completed page and advances the resume cursor.
   *
   * `pageIndex` is the next page to collect. A stale or equal commit is
   * ignored, which is what makes checkpoint replay idempotent.
   */
  async commitPage(
    taskId: string,
    pageIndex: number,
    options: CommitPageOptions = {},
  ): Promise<TaskCheckpoint> {
    const current = await this.read(taskId);
    if (current.pageIndex > pageIndex) {
      return current;
    }
    if (current.done) {
      return current;
    }

    const updatedAt = options.updatedAt ?? this.now();
    const cursor = options.cursor ?? encodePageCheckpoint(pageIndex);
    const record: CheckpointRecord = {
      taskId,
      updatedAt,
      pageIndex,
      cursor,
      ...(options.url === undefined ? {} : { url: options.url }),
      ...(options.data === undefined ? {} : { data: options.data }),
    };
    await this.store.save(record);

    return {
      taskId,
      pageIndex,
      done: false,
      cursor,
      updatedAt,
      ...(options.url === undefined ? {} : { url: options.url }),
    };
  }

  /**
   * Commits a terminal page marker.
   *
   * The page index stays on the last collected page; `done` tells recovery and
   * resume to complete the task instead of fabricating `page:N+1`.
   */
  async commitDone(
    taskId: string,
    lastPageIndex: number,
    options: CommitPageOptions = {},
  ): Promise<TaskCheckpoint> {
    const current = await this.read(taskId);
    if (current.pageIndex > lastPageIndex) {
      return current;
    }

    const updatedAt = options.updatedAt ?? this.now();
    const cursor = encodeDoneCheckpoint(lastPageIndex);
    const record: CheckpointRecord = {
      taskId,
      updatedAt,
      pageIndex: lastPageIndex,
      cursor,
      data: { done: true, pageIndex: lastPageIndex },
      ...(options.url === undefined ? {} : { url: options.url }),
    };
    await this.store.save(record);

    return {
      taskId,
      pageIndex: lastPageIndex,
      done: true,
      cursor,
      updatedAt,
      ...(options.url === undefined ? {} : { url: options.url }),
    };
  }

  async latestPage(taskId: string): Promise<number> {
    return (await this.read(taskId)).pageIndex;
  }
}
