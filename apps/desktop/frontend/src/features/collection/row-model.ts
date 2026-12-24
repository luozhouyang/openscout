import type {
  CollectionFailure,
  ResearchTask,
  SocialCaptureRunStatus,
  SocialCaptureRunSummary,
  TaskStatus,
} from '@openscout/contracts';

export type CollectionKind = 'marketplace' | 'social';
export type UnifiedStatus = TaskStatus | SocialCaptureRunStatus;
export type StatusTone = 'neutral' | 'progress' | 'attention' | 'success' | 'danger';
export type RowFilter = 'all' | 'running' | 'marketplace' | 'social';

/** Recent rows shown in the merged table; older rows are cut client-side. */
export const COLLECTION_ROW_LIMIT = 50;

export interface CollectionRow {
  key: string;
  kind: CollectionKind;
  platform: string;
  target: string;
  status: UnifiedStatus;
  progress?: number;
  counts?: { posts: number; comments: number };
  attention: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  /** Marketplace task diagnostics (latest persisted failure and retry state). */
  lastFailure?: CollectionFailure;
  lastStage?: string;
  lastProgressMessage?: string;
  lastActivityAt?: string;
  nextAttemptAt?: string;
  attemptCount?: number;
}

/**
 * Five tones for two different status enums: "attention" is where
 * waiting_for_browser, retry_scheduled and paused meet, so pending work reads
 * as one group. Blocked needs a human and shares the danger tone with failed.
 */
const STATUS_TONES: Record<UnifiedStatus, StatusTone> = {
  pending: 'neutral',
  queued: 'neutral',
  cancelled: 'neutral',
  running: 'progress',
  cancel_requested: 'attention',
  waiting_for_browser: 'attention',
  retry_scheduled: 'attention',
  blocked: 'danger',
  paused: 'attention',
  partial: 'attention',
  completed: 'success',
  failed: 'danger',
};

export function statusTone(status: UnifiedStatus): StatusTone {
  return STATUS_TONES[status];
}

export function marketplaceRow(task: ResearchTask): CollectionRow {
  const needsAttention =
    task.lastFailure !== undefined || task.status === 'blocked' || task.status === 'failed';

  return {
    key: `marketplace:${task.id}`,
    kind: 'marketplace',
    platform: task.platforms[0] ?? '',
    target: task.input.goal,
    status: task.status,
    progress: task.progress,
    attention: needsAttention ? 1 : 0,
    createdAt: task.createdAt,
    ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
    ...(task.completedAt === undefined ? {} : { completedAt: task.completedAt }),
    ...(task.lastFailure === undefined ? {} : { lastFailure: task.lastFailure }),
    ...(task.lastStage === undefined ? {} : { lastStage: task.lastStage }),
    ...(task.lastProgressMessage === undefined
      ? {}
      : { lastProgressMessage: task.lastProgressMessage }),
    ...(task.lastActivityAt === undefined ? {} : { lastActivityAt: task.lastActivityAt }),
    ...(task.nextAttemptAt === undefined ? {} : { nextAttemptAt: task.nextAttemptAt }),
    ...(task.attemptCount === undefined ? {} : { attemptCount: task.attemptCount }),
  };
}

/**
 * A social run has no percentage; its counts are the honest progress signal,
 * so this row never invents one.
 */
export function socialRow(run: SocialCaptureRunSummary): CollectionRow {
  const target =
    run.query ?? (run.subject === undefined ? run.id : `${run.subject.type} ${run.subject.id}`);

  return {
    key: `social:${run.id}`,
    kind: 'social',
    platform: run.platformId,
    target,
    status: run.status,
    counts: { posts: run.postCount, comments: run.commentCount },
    attention: run.warnings.length + run.errors.length,
    createdAt: run.createdAt,
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    ...(run.completedAt === undefined ? {} : { completedAt: run.completedAt }),
  };
}

export function mergeRows(
  tasks: readonly ResearchTask[],
  runs: readonly SocialCaptureRunSummary[],
  limit: number = COLLECTION_ROW_LIMIT,
): { rows: CollectionRow[]; truncated: boolean } {
  const rows = [...tasks.map(marketplaceRow), ...runs.map(socialRow)].sort((left, right) =>
    right.createdAt.localeCompare(left.createdAt),
  );

  return { rows: rows.slice(0, limit), truncated: rows.length > limit };
}

const RUNNING_STATUSES: ReadonlySet<UnifiedStatus> = new Set<UnifiedStatus>([
  'pending',
  'running',
  'waiting_for_browser',
  'paused',
  'retry_scheduled',
  'blocked',
]);

export function matchesFilter(row: CollectionRow, filter: RowFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'running':
      return RUNNING_STATUSES.has(row.status);
    case 'marketplace':
      return row.kind === 'marketplace';
    case 'social':
      return row.kind === 'social';
  }
}

export function countByFilter(rows: readonly CollectionRow[]): Record<RowFilter, number> {
  const counts: Record<RowFilter, number> = {
    all: rows.length,
    running: 0,
    marketplace: 0,
    social: 0,
  };
  for (const row of rows) {
    if (matchesFilter(row, 'running')) {
      counts.running += 1;
    }
    if (row.kind === 'marketplace') {
      counts.marketplace += 1;
    } else {
      counts.social += 1;
    }
  }
  return counts;
}
