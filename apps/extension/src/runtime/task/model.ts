import type {
  AuthState,
  CollectionFailure,
  QuickCaptureRequest,
  SocialCaptureTask,
} from '@openscout/contracts';

/** One task lifecycle model shared by collection, quick, session and social tasks. */
export type TaskKind = 'task' | 'quick' | 'session' | 'social';

export type TaskStatus =
  | 'accepted'
  | 'running'
  | 'paused'
  | 'partial'
  | 'completed'
  | 'failed'
  | 'cancelled';

/** Counters accumulated by a task, independent of task kind. */
export interface TaskProgress {
  posts: number;
  comments: number;
  pages: number;
  batches: number;
  /** Detail pages that finished, whether they succeeded or not. */
  details: number;
}

/** One bounded task error, carrying a stable code. */
export interface TaskDiagnostic {
  code: string;
  message: string;
  at: string;
}

/** Unified persisted state for every kind of task the extension runs. */
export interface TaskRecord {
  taskId: string;
  status: TaskStatus;
  kind?: TaskKind | undefined;
  name?: string | undefined;
  platform?: string | undefined;
  action?: string | undefined;
  query?: string | undefined;
  url?: string | undefined;
  /** Selected market whose currency/storefront the task must match. */
  marketId?: string | undefined;
  /** Currency expected for the selected market (e.g. USD). */
  expectedCurrency?: string | undefined;
  maxItems?: number | undefined;
  /** Per-task page cap; overrides the dispatcher default when present. */
  maxPages?: number | undefined;
  /** Expected page login state; a mismatch fails the task without retrying. */
  expectedAuthState?: AuthState | undefined;
  /** Login state observed when the task last ran. Not a credential. */
  authState?: AuthState | undefined;
  /** Scheduled plan that produced the task; empty for manual tasks. */
  scheduleId?: string | undefined;
  /** When true results stay local and are never sent as desktop envelopes. */
  localOnly?: boolean | undefined;
  checkpoint?: string | undefined;
  recordsCollected: number;
  resultCount?: number | undefined;
  /** Desktop delivery attempt id echoed on accepted/heartbeat/failed events. */
  attemptId?: string | undefined;
  /** Desktop-assigned execution id carried on v2 BusinessEnvelopes. */
  executionId?: string | undefined;
  /** Timestamp when the current accepted pass began. */
  acceptedAt?: string | undefined;
  error?: string | undefined;
  /** Stable error classification for `task.failed` (e.g. EXTRACTION_FAILED). */
  errorCode?: string | undefined;
  /** Structured failure retained for retry scheduling and diagnostics. */
  failure?: CollectionFailure | undefined;
  createdAt?: string | undefined;
  updatedAt: string;
  completedAt?: string | undefined;
  message?: string | undefined;

  /** Shared progress counters used by capture/social tasks and the desktop. */
  progress: TaskProgress;
  /** Social capture payload; present when `kind === 'social'`. */
  socialTask?: SocialCaptureTask | undefined;
  /** Accepted batch ids, oldest first; the ack/idempotency key set. */
  batchIds: string[];
  /** Search-result post URLs, in capture order, bounded. */
  detailUrls: string[];
  /** True once the content script reported the search phase finished. */
  searchComplete: boolean;
  /** Detail pages planned after the search phase. */
  detailsPlanned: number;
  /** True once a done batch or a completed content status arrived. */
  doneReceived: boolean;
  errors: TaskDiagnostic[];
  warnings: string[];

  /**
   * `session` rows are driven by `CaptureSessionService`, never by the task
   * dispatcher queue, and sync through `collect.session` batches.
   */
  syncedBatchIndex?: number | undefined;
  /**
   * Highest *contiguous* session batch index acknowledged by the desktop.
   * Out-of-order acknowledgements live in `ackedBatchIndexes` until the gap
   * before them is filled.
   */
  ackedBatchIndexes?: number[] | undefined;
  /** Stable batch index of the empty done marker emitted by `stop()`. */
  doneBatchIndex?: number | undefined;
  /** True once the desktop accepted the session's done marker. */
  doneAcked?: boolean | undefined;
  /** Consecutive non-rate-limit failures per batch index (string keys). */
  batchAttempts?: Record<string, number> | undefined;
  /** Stops session replay after a batch is permanently rejected or exhausted. */
  syncPaused?: boolean | undefined;
  /** Batch index that caused the pause, for the retry action message. */
  syncPausedBatchIndex?: number | undefined;
  title?: string | undefined;
  targetKind?: 'listing' | 'card' | undefined;
  completeness?: number | undefined;
  quickRequest?: QuickCaptureRequest | undefined;
  /** Legacy pre-request quick payload; retained only to read old rows. */
  quickPayload?: unknown;
  syncedAt?: string | undefined;
  ackErrorCode?: string | undefined;
  ackMessage?: string | undefined;
  replayAttempts?: number | undefined;
  /** Browsing tab that initiated the quick add, used for ack feedback. */
  sourceTabId?: number | undefined;
}

/** One batch of records produced by a collection task. */
export interface ResultRecord {
  resultId: string;
  taskId: string;
  platform: string;
  pageUrl: string;
  records: unknown[];
  extractedAt: string;
  pageIndex?: number | undefined;
  chunkIndex?: number | undefined;
  totalChunks?: number | undefined;
  /** Adapter cursor for the page after this chunk, when pagination continues. */
  nextCheckpoint?: string | undefined;
  /** Action that produced the records; `reviews` routes them to the review table. */
  action?: string | undefined;
  /** Page-level login state at extraction time. Not a credential. */
  authState?: AuthState | undefined;
  warnings: string[];
  receivedAt: string;
  /** Set once the desktop acknowledged chunk ingestion; confirmed rows skip replay. */
  deliveredAt?: string | undefined;
}

/** Resume information for a task that may be interrupted by a restart. */
export interface CheckpointRecord {
  taskId: string;
  updatedAt: string;
  pageIndex?: number | undefined;
  cursor?: string | undefined;
  url?: string | undefined;
  data?: unknown;
}

export function emptyTaskProgress(): TaskProgress {
  return { posts: 0, comments: 0, pages: 0, batches: 0, details: 0 };
}

/** Defaults for unified task fields so creation sites stay uniform. */
export function taskDefaults(): Pick<
  TaskRecord,
  | 'recordsCollected'
  | 'progress'
  | 'batchIds'
  | 'detailUrls'
  | 'searchComplete'
  | 'detailsPlanned'
  | 'doneReceived'
  | 'errors'
  | 'warnings'
> {
  return {
    recordsCollected: 0,
    progress: emptyTaskProgress(),
    batchIds: [],
    detailUrls: [],
    searchComplete: false,
    detailsPlanned: 0,
    doneReceived: false,
    errors: [],
    warnings: [],
  };
}

export const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export function isTaskTerminal(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.has(status);
}
