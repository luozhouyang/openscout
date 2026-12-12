import { createHash } from 'node:crypto';

import {
  SocialCaptureBatchPayloadSchema,
  SocialCaptureStatusSchema,
  SocialCaptureTaskSchema,
  type JsonObject,
  type JsonValue,
  type SocialCaptureAck,
  type SocialCaptureBatchPayload,
  type SocialCaptureStatus,
  type SocialCaptureTask,
  type SocialEngagement,
  type SocialPlatform,
  type SocialPost,
  type SocialSignalSubjectType,
} from '@product-scout/contracts';
import {
  EvidenceRepository,
  ListingRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostListingRepository,
  SocialPostRepository,
  SocialTrendRepository,
  type SocialCommentRecord,
  type SocialIngestRunRecord,
  type SocialIngestRunStatus,
  type SocialMetricRecord,
  type SocialPostRecord,
} from '@product-scout/database';
import type { SocialMetricSnapshot } from '@product-scout/intelligence';
import { AppError, newId } from '@product-scout/shared';

import type {
  SocialIngestService,
  SocialIngestWindow,
  SocialSignalCommentInput,
  SocialSignalSubject,
} from './social-ingest-service.ts';
import type { SocialSubjectResolver } from './social-subject-resolver.ts';

/**
 * Capture run lifecycle for the Chrome extension.
 *
 * A run is the unit a user starts (a task) or streams into (a browsing
 * session). This service owns the run row, batch admission and finalization:
 *
 *   startTask -> run(pending) -> transport sends the task
 *   handleBatch -> ingest writes the batch -> run counters/window/batch ids
 *   handleBatch(done) / status completed -> finalizeRun(signals + trend + status)
 *
 * The per-row write pipeline lives in `SocialIngestService`. Finalization is
 * idempotent: a terminal run is never rewritten, and signals/evidence use
 * deterministic ids so a retried finalize inserts nothing new.
 */

/** Provider recorded on every run started by the extension. */
export const SOCIAL_CAPTURE_PROVIDER = 'chrome-extension';

/** Run kind/access method for user-assisted extension capture. */
export const SOCIAL_CAPTURE_KIND = 'user-assisted';
export const SOCIAL_CAPTURE_ACCESS_METHOD = 'user-assisted';

/** Default caps requested from the extension; callers may lower them. */
export const SOCIAL_CAPTURE_TASK_DEFAULTS = {
  maxItems: 100,
  maxPages: 5,
  maxDetailPosts: 10,
  maxCommentsPerPost: 100,
  maxComments: 500,
} as const;

/** Methodology attached to the inferred evidence behind a trend point. */
export const SOCIAL_TREND_EVIDENCE_METHODOLOGY =
  'capture-run mention volume; not search demand or sales';

/** A session without a batch for this long is finalized instead of left running. */
export const SOCIAL_CAPTURE_IDLE_SESSION_MS = 30 * 60 * 1000;

const MAX_RUN_BATCH_IDS = 1_000;
const MAX_RUN_WARNINGS = 50;
const MAX_RUN_ERRORS = 100;

const TERMINAL_RUN_STATUSES: ReadonlySet<SocialIngestRunStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

const SOCIAL_PLATFORMS: ReadonlySet<string> = new Set([
  'tiktok',
  'pinterest',
  'reddit',
  'instagram',
  'youtube',
  'x',
]);

const SOCIAL_SUBJECT_TYPES: ReadonlySet<string> = new Set([
  'listing',
  'product',
  'niche',
  'keyword',
  'opportunity',
  'category',
]);

/** Subject types whose cohort is the run's own captured posts. */
const RUN_COHORT_SUBJECT_TYPES: ReadonlySet<SocialSignalSubjectType> = new Set([
  'keyword',
  'niche',
  'opportunity',
  'category',
]);

/** Narrow transport implemented by the desktop extension gateway. */
export interface SocialCaptureTransport {
  isConnected(): boolean;
  startTask(task: SocialCaptureTask): Promise<void>;
  cancelTask(taskId: string): Promise<void>;
}

export interface StartSocialCaptureTaskInput {
  platform: SocialPlatform;
  target: SocialCaptureTask['target'];
  depth: SocialCaptureTask['depth'];
  subject: SocialSignalSubject;
  /**
   * Search term or hashtag recorded on the run. A search target defaults to
   * its query so trend points still link back to the captured term.
   */
  query?: string;
  window?: SocialIngestWindow;
  maxItems?: number;
  maxPages?: number;
  maxDetailPosts?: number;
  maxCommentsPerPost?: number;
  maxComments?: number;
  /** Platform adapter version reported by the extension, when known. */
  adapterVersion?: string;
  /** Extension build version, when known. */
  extensionVersion?: string;
}

/**
 * One desktop request to start a user-assisted capture session.
 *
 * Unlike a task, the desktop does not pick a target URL or depth: the
 * extension asks the user for host access and follows whatever social tab is
 * active. No run is created until the first session batch arrives.
 */
export interface StartSocialCaptureSessionInput {
  platform: SocialPlatform;
  query: string;
  subject: SocialSignalSubject;
  caps?: {
    maxItems?: number;
    maxPages?: number;
    maxCommentsPerPost?: number;
    maxComments?: number;
  };
}

export interface SocialCaptureTaskResult {
  runId: string;
  status: SocialIngestRunStatus;
  task: SocialCaptureTask;
}

export interface SocialCaptureRepositories {
  runs: SocialIngestRunRepository;
  posts: SocialPostRepository;
  comments: SocialCommentRepository;
  metrics: SocialMetricRepository;
  postListings: SocialPostListingRepository;
  listings: ListingRepository;
  evidence: EvidenceRepository;
  trends: SocialTrendRepository;
}

export interface SocialCaptureServiceOptions {
  /** Extension batch writer; the capture service owns the run lifecycle. */
  ingest: SocialIngestService;
  subjectResolver: SocialSubjectResolver;
  repositories: SocialCaptureRepositories;
  /**
   * Extension channel. Without it every `startTask` reports
   * BROWSER_DISCONNECTED while batches stay ingestable for tests and recovery.
   */
  transport?: SocialCaptureTransport;
  now?: () => Date;
  createId?: () => string;
}

/** No channel configured: tasks are refused, batches may still be recovered. */
const DISCONNECTED_TRANSPORT: SocialCaptureTransport = {
  isConnected: () => false,
  async startTask(): Promise<void> {
    throw new AppError('BROWSER_DISCONNECTED', 'The extension is not connected');
  },
  async cancelTask(): Promise<void> {
    // Nothing to cancel on the extension; the local run is still marked.
  },
};

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function isTerminalStatus(status: SocialIngestRunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

function isSocialPlatform(value: string | undefined): value is SocialPlatform {
  return value !== undefined && SOCIAL_PLATFORMS.has(value);
}

function acceptedAck(batchId: string): SocialCaptureAck {
  return { batchId, status: 'accepted', retryable: false };
}

function rejectedAck(batchId: string, errorCode: string, message: string): SocialCaptureAck {
  return {
    batchId,
    status: 'rejected',
    retryable: false,
    errorCode,
    message: message.length <= 500 ? message : message.slice(0, 500),
  };
}

function payloadBatchId(payload: unknown): string {
  if (typeof payload === 'object' && payload !== null) {
    const value = (payload as { batchId?: unknown }).batchId;
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return 'unknown-batch';
}

function describeIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>): string {
  const fields = [...new Set(issues.map((issue) => issue.path.join('.')))]
    .filter((field) => field.length > 0)
    .slice(0, 10)
    .join(', ');
  return fields.length === 0
    ? 'failed contract validation'
    : `failed contract validation (${fields})`;
}

function stringWarnings(warnings: readonly JsonValue[]): string[] {
  return warnings.filter((warning): warning is string => typeof warning === 'string');
}

function jsonErrors(errors: readonly JsonValue[]): JsonObject[] {
  return errors.filter(
    (error): error is JsonObject =>
      typeof error === 'object' && error !== null && !Array.isArray(error),
  );
}

function captureErrorJson(code: string, message: string): JsonObject {
  return {
    code,
    message: message.length <= 500 ? message : message.slice(0, 500),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parses a timestamp; invalid values never win a min/max comparison. */
function timestampOf(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

interface BoundedTimestamp {
  value: string;
  timestamp: number;
}

function narrowTimestamp(
  current: BoundedTimestamp | undefined,
  value: string | undefined,
  direction: 'earliest' | 'latest',
): BoundedTimestamp | undefined {
  const timestamp = timestampOf(value);
  if (timestamp === undefined || value === undefined) {
    return current;
  }
  if (current === undefined) {
    return { value, timestamp };
  }
  const wins =
    direction === 'earliest' ? timestamp < current.timestamp : timestamp > current.timestamp;
  return wins ? { value, timestamp } : current;
}

/**
 * Observation window of one batch: the payload capture time plus the
 * provenance of every record and comment. A batch without a single valid
 * timestamp has no window.
 */
function captureWindowOf(batch: SocialCaptureBatchPayload): SocialIngestWindow | undefined {
  let earliest: BoundedTimestamp | undefined;
  let latest: BoundedTimestamp | undefined;

  const consider = (value: string | undefined): void => {
    earliest = narrowTimestamp(earliest, value, 'earliest');
    latest = narrowTimestamp(latest, value, 'latest');
  };

  consider(batch.capturedAt);
  for (const record of batch.records) {
    consider(record.provenance.capturedAt);
  }
  for (const comment of batch.comments ?? []) {
    consider(comment.provenance.capturedAt);
  }

  return earliest === undefined || latest === undefined
    ? undefined
    : { from: earliest.value, to: latest.value };
}

/** Reads the persisted `{ type, id }` subject without trusting stored JSON. */
function readRunSubject(run: SocialIngestRunRecord): SocialSignalSubject | undefined {
  const subject = run.subject;
  if (subject === undefined) {
    return undefined;
  }
  const type = subject['type'];
  const id = subject['id'];
  if (
    typeof type !== 'string' ||
    !SOCIAL_SUBJECT_TYPES.has(type) ||
    typeof id !== 'string' ||
    id.length === 0
  ) {
    return undefined;
  }
  return { type: type as SocialSignalSubjectType, id };
}

/** The run's capture platform; a capture run targets exactly one platform. */
function runPlatform(run: SocialIngestRunRecord): SocialPlatform | undefined {
  const [platform] = run.platforms;
  return isSocialPlatform(platform) ? platform : undefined;
}

/** Product URLs survive in post attributes; signals never need them. */
function productLinksOf(attributes: JsonObject): string[] {
  const value = attributes['productLinks'];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Converts a stored post row into the domain shape the signal engine expects.
 * The provenance is the capture path: posts reach this table only through
 * user-assisted extension batches.
 */
function toSignalPost(record: SocialPostRecord): SocialPost {
  return {
    id: record.id,
    platform: record.platform,
    externalId: record.externalId,
    kind: record.kind,
    url: record.url,
    ...(record.title === undefined ? {} : { title: record.title }),
    ...(record.text === undefined ? {} : { text: record.text }),
    ...(record.language === undefined ? {} : { language: record.language }),
    ...(record.authorExternalId === undefined
      ? {}
      : {
          author: {
            platform: record.platform,
            externalId: record.authorExternalId,
            ...(record.authorHandle === undefined ? {} : { handle: record.authorHandle }),
            ...(record.authorDisplayName === undefined
              ? {}
              : { displayName: record.authorDisplayName }),
            ...(record.authorFollowerCount === undefined
              ? {}
              : { followerCount: record.authorFollowerCount }),
          },
        }),
    hashtags: [],
    mentions: [],
    media: [],
    productLinks: productLinksOf(record.attributes),
    engagement: {},
    ...(record.publishedAt === undefined ? {} : { publishedAt: record.publishedAt }),
    provenance: {
      accessMethod: 'user-assisted',
      providerId: SOCIAL_CAPTURE_PROVIDER,
      sourceUrl: record.url,
      collectedAt: record.firstSeenAt,
    },
    qualityFlags: record.qualityFlags,
    attributes: record.attributes,
  };
}

/** Builds the append-only engagement snapshot without inventing zero counts. */
function toMetricSnapshot(record: SocialMetricRecord): SocialMetricSnapshot {
  const engagement: SocialEngagement = {
    ...(record.viewCount === undefined ? {} : { viewCount: record.viewCount }),
    ...(record.likeCount === undefined ? {} : { likeCount: record.likeCount }),
    ...(record.commentCount === undefined ? {} : { commentCount: record.commentCount }),
    ...(record.shareCount === undefined ? {} : { shareCount: record.shareCount }),
    ...(record.saveCount === undefined ? {} : { saveCount: record.saveCount }),
    ...(record.repostCount === undefined ? {} : { repostCount: record.repostCount }),
    ...(record.quoteCount === undefined ? {} : { quoteCount: record.quoteCount }),
    ...(record.score === undefined ? {} : { score: record.score }),
    ...(record.upvoteRatio === undefined ? {} : { upvoteRatio: record.upvoteRatio }),
  };
  return { postId: record.postId, observedAt: record.observedAt, engagement };
}

function toCommentSignalInput(comment: SocialCommentRecord): SocialSignalCommentInput {
  return {
    id: comment.id,
    text: comment.text ?? '',
    ...(comment.evidenceId === undefined ? {} : { evidenceId: comment.evidenceId }),
  };
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Persisted task configuration: the wire target plus the depth and the caps
 * that were actually requested, so a run can be inspected and replayed.
 */
function taskTargetJson(task: SocialCaptureTask, query: string | undefined): JsonObject {
  return {
    ...task.target,
    depth: task.depth,
    caps: {
      maxItems: task.maxItems ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxItems,
      maxPages: task.maxPages ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxPages,
      maxDetailPosts: task.maxDetailPosts ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxDetailPosts,
      maxCommentsPerPost:
        task.maxCommentsPerPost ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxCommentsPerPost,
      maxComments: task.maxComments ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxComments,
    },
    ...(query === undefined ? {} : { query }),
  };
}

export class SocialCaptureService {
  private readonly ingest: SocialIngestService;
  private readonly subjectResolver: SocialSubjectResolver;
  private readonly runs: SocialIngestRunRepository;
  private readonly posts: SocialPostRepository;
  private readonly comments: SocialCommentRepository;
  private readonly metrics: SocialMetricRepository;
  private readonly postListings: SocialPostListingRepository;
  private readonly listings: ListingRepository;
  private readonly evidence: EvidenceRepository;
  private readonly trends: SocialTrendRepository;
  private readonly transport: SocialCaptureTransport;
  private readonly now: () => Date;
  private readonly createId: () => string;
  /**
   * In-process last-activity clock per run. The run table has no `updatedAt`
   * column, so the idle sweep uses this map first and falls back to the
   * persisted started/completed/created timestamps after a restart.
   */
  private readonly lastActivityByRun = new Map<string, number>();

  constructor(options: SocialCaptureServiceOptions) {
    this.ingest = options.ingest;
    this.subjectResolver = options.subjectResolver;
    this.runs = options.repositories.runs;
    this.posts = options.repositories.posts;
    this.comments = options.repositories.comments;
    this.metrics = options.repositories.metrics;
    this.postListings = options.repositories.postListings;
    this.listings = options.repositories.listings;
    this.evidence = options.repositories.evidence;
    this.trends = options.repositories.trends;
    this.transport = options.transport ?? DISCONNECTED_TRANSPORT;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? newId;
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  private touch(runId: string): void {
    this.lastActivityByRun.set(runId, this.now().getTime());
  }

  /**
   * Starts one capture task.
   *
   * The subject is validated before anything is persisted, and a disconnected
   * extension fails before a run row exists. A task the transport rejects
   * leaves a failed run (never a dangling running row) and rethrows so the
   * caller sees the transport error.
   */
  async startTask(input: StartSocialCaptureTaskInput): Promise<SocialCaptureTaskResult> {
    const subject = this.subjectResolver.resolve(input.subject);
    if (!this.transport.isConnected()) {
      throw new AppError('BROWSER_DISCONNECTED', 'The extension is not connected');
    }

    const runId = this.createId();
    const task = this.buildTask(runId, input, subject);
    const startedAt = this.timestamp();
    const query = input.query ?? (input.target.kind === 'search' ? input.target.query : undefined);

    this.runs.create({
      id: runId,
      kind: SOCIAL_CAPTURE_KIND,
      accessMethod: SOCIAL_CAPTURE_ACCESS_METHOD,
      provider: SOCIAL_CAPTURE_PROVIDER,
      mode: 'task',
      target: taskTargetJson(task, query),
      subject: { type: subject.type, id: subject.id },
      ...(query === undefined ? {} : { query }),
      platforms: [input.platform],
      // Only a window chosen by the caller is declared; the window a task
      // observes from its batches is derived and may move.
      windowDeclared: input.window !== undefined,
      ...(input.window === undefined
        ? {}
        : { windowFrom: input.window.from, windowTo: input.window.to }),
      status: 'pending',
      startedAt,
      createdAt: startedAt,
      ...(input.adapterVersion === undefined ? {} : { adapterVersion: input.adapterVersion }),
      ...(input.extensionVersion === undefined ? {} : { extensionVersion: input.extensionVersion }),
    });

    try {
      await this.transport.startTask(task);
    } catch (error) {
      // A cancel or a status may have terminalized the run while the
      // transport was starting it; never overwrite that terminal state.
      const current = this.runs.findById(runId);
      if (current !== undefined && !isTerminalStatus(current.status)) {
        this.runs.complete(runId, {
          status: 'failed',
          completedAt: this.timestamp(),
          errorCount: 1,
          errors: [captureErrorJson('CAPTURE_START_FAILED', errorMessage(error))],
        });
      }
      this.lastActivityByRun.delete(runId);
      throw error;
    }

    const run = this.runs.findById(runId);
    if (run === undefined) {
      throw new AppError('INTERNAL_ERROR', `social capture run disappeared: ${runId}`);
    }
    this.touch(runId);
    return { runId, status: run.status, task };
  }

  /** Validates the task caps and shape with the wire contract. */
  private buildTask(
    taskId: string,
    input: StartSocialCaptureTaskInput,
    subject: { type: SocialSignalSubjectType; id: string },
  ): SocialCaptureTask {
    if (input.window !== undefined) {
      const from = timestampOf(input.window.from);
      const to = timestampOf(input.window.to);
      if (from === undefined || to === undefined || from > to) {
        throw new AppError('INVALID_INPUT', 'capture window must be a valid range');
      }
    }

    const parsed = SocialCaptureTaskSchema.safeParse({
      taskId,
      platform: input.platform,
      target: input.target,
      depth: input.depth,
      maxItems: input.maxItems ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxItems,
      maxPages: input.maxPages ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxPages,
      maxDetailPosts: input.maxDetailPosts ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxDetailPosts,
      maxCommentsPerPost:
        input.maxCommentsPerPost ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxCommentsPerPost,
      maxComments: input.maxComments ?? SOCIAL_CAPTURE_TASK_DEFAULTS.maxComments,
      subject: { type: subject.type, id: subject.id },
      ...(input.window === undefined
        ? {}
        : { window: { from: input.window.from, to: input.window.to } }),
    });
    if (!parsed.success) {
      throw new AppError(
        'INVALID_INPUT',
        `invalid capture task: ${describeIssues(parsed.error.issues)}`,
      );
    }
    return parsed.data;
  }

  /**
   * Admits one extension batch.
   *
   * Task batches must reference an existing run. Session batches create their
   * run lazily from the first payload's subject, so an unknown session is
   * rejected rather than persisted with an empty scope. A duplicate batch id
   * is acknowledged without writing or counting twice; a cancelled run ignores
   * later batches.
   */
  async handleBatch(payload: SocialCaptureBatchPayload): Promise<SocialCaptureAck> {
    const parsed = SocialCaptureBatchPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      return rejectedAck(
        payloadBatchId(payload),
        'INVALID_BATCH',
        `invalid capture batch: ${describeIssues(parsed.error.issues)}`,
      );
    }
    const batch = parsed.data;
    const resolution = this.resolveRunForBatch(batch);
    if ('ack' in resolution) {
      return resolution.ack;
    }
    const { run } = resolution;

    if (run.batchIds.includes(batch.batchId)) {
      // A retried done batch may be the only finalize trigger when the first
      // acknowledgement was lost after the batch was recorded. Finalization
      // is idempotent, so replaying it never writes twice.
      if (batch.done && !isTerminalStatus(run.status)) {
        this.finalizeRun(run.id);
      }
      return acceptedAck(batch.batchId);
    }
    if (run.status === 'cancelled') {
      // Cancellation is final: acknowledge so the extension stops retrying,
      // but never write late rows into a cancelled capture.
      return acceptedAck(batch.batchId);
    }
    if (isTerminalStatus(run.status)) {
      return rejectedAck(
        batch.batchId,
        'RUN_TERMINAL',
        `capture run ${run.id} is already ${run.status}`,
      );
    }
    // A capture run targets one platform; allowing a mixed batch would put the
    // wrong platform on the run's comment signals and trend evidence.
    if (run.platforms.length > 0 && !run.platforms.includes(batch.platform)) {
      return rejectedAck(
        batch.batchId,
        'PLATFORM_MISMATCH',
        `batch platform ${batch.platform} does not match run platform ${run.platforms.join(', ')}`,
      );
    }

    const result = await this.ingest.ingestBatch({
      runId: run.id,
      batchId: batch.batchId,
      platform: batch.platform,
      records: batch.records,
      ...(batch.comments === undefined ? {} : { comments: batch.comments }),
      capturedAt: batch.capturedAt,
      ...(batch.pageUrl === undefined ? {} : { pageUrl: batch.pageUrl }),
      warnings: batch.warnings,
    });

    // Ingestion awaited: a status or cancel may have arrived meanwhile. The
    // batch rows are already written (idempotent), but the run must never be
    // resurrected from a terminal state or re-counted twice.
    const current = this.runs.findById(run.id) ?? run;
    if (current.batchIds.includes(batch.batchId) || isTerminalStatus(current.status)) {
      return acceptedAck(batch.batchId);
    }

    // `ingestBatch` already returns the payload warnings first, so appending
    // `batch.warnings` here would record every envelope warning twice.
    const warnings = [...stringWarnings(current.warnings), ...result.warnings].slice(
      -MAX_RUN_WARNINGS,
    );
    const errors = [
      ...jsonErrors(current.errors),
      ...result.errors.map((error) => captureErrorJson(error.code, error.message)),
    ].slice(-MAX_RUN_ERRORS);
    const windowUpdate = this.nextRunWindow(current, batch);

    this.runs.update(run.id, {
      status: 'running',
      postCount: current.postCount + result.postCount,
      commentCount: current.commentCount + result.commentCount,
      // recordCount is rows seen: posts plus comments, including replays.
      recordCount: current.recordCount + result.postCount + result.commentCount,
      importedCount: current.importedCount + result.importedCount + result.commentsImportedCount,
      updatedCount: current.updatedCount + result.updatedCount + result.commentsUpdatedCount,
      skippedCount: current.skippedCount + result.skippedCount + result.commentsSkippedCount,
      errorCount: current.errorCount + result.errorCount,
      postIds: uniqueStrings([...current.postIds, ...result.postIds]),
      batchIds: [...current.batchIds, batch.batchId].slice(-MAX_RUN_BATCH_IDS),
      warnings,
      errors,
      ...(windowUpdate === undefined
        ? {}
        : { windowFrom: windowUpdate.from, windowTo: windowUpdate.to }),
    });
    this.touch(run.id);

    if (batch.done) {
      this.finalizeRun(run.id);
    }

    // Sweep on each accepted batch, never on a tight timer. A stale session is
    // finalized as partial when the extension stops sending without a done
    // marker; this batch's own run was just touched and is never swept.
    this.sweepIdleSessions();

    return acceptedAck(batch.batchId);
  }

  private resolveRunForBatch(
    batch: SocialCaptureBatchPayload,
  ): { run: SocialIngestRunRecord } | { ack: SocialCaptureAck } {
    if (batch.mode === 'task') {
      if (batch.taskId === undefined) {
        return { ack: rejectedAck(batch.batchId, 'INVALID_BATCH', 'a task batch needs a taskId') };
      }
      const run = this.runs.findById(batch.taskId);
      if (run === undefined) {
        return {
          ack: rejectedAck(batch.batchId, 'NOT_FOUND', `unknown capture task: ${batch.taskId}`),
        };
      }
      if (run.mode === 'session') {
        return {
          ack: rejectedAck(
            batch.batchId,
            'INVALID_INPUT',
            `capture run ${run.id} is a browsing session, not a task`,
          ),
        };
      }
      return { run };
    }

    if (batch.sessionId === undefined) {
      return {
        ack: rejectedAck(batch.batchId, 'INVALID_BATCH', 'a session batch needs a sessionId'),
      };
    }

    const existing = this.runs.findById(batch.sessionId);
    if (existing !== undefined) {
      if (existing.mode === 'task') {
        return {
          ack: rejectedAck(
            batch.batchId,
            'INVALID_INPUT',
            `capture run ${existing.id} is a task run, not a browsing session`,
          ),
        };
      }
      return { run: existing };
    }

    const subjectRef = batch.session?.subject;
    if (subjectRef === undefined) {
      return {
        ack: rejectedAck(
          batch.batchId,
          'SUBJECT_REQUIRED',
          'the first session batch must carry a subject',
        ),
      };
    }

    let subject: { type: SocialSignalSubjectType; id: string };
    try {
      subject = this.subjectResolver.resolve(subjectRef);
    } catch (error) {
      return { ack: rejectedAck(batch.batchId, 'SUBJECT_INVALID', errorMessage(error)) };
    }

    const startedAt = this.timestamp();
    const run = this.runs.create({
      id: batch.sessionId,
      kind: SOCIAL_CAPTURE_KIND,
      accessMethod: SOCIAL_CAPTURE_ACCESS_METHOD,
      provider: SOCIAL_CAPTURE_PROVIDER,
      mode: 'session',
      subject: { type: subject.type, id: subject.id },
      ...(batch.session?.query === undefined ? {} : { query: batch.session.query }),
      platforms: [batch.platform],
      // A browsing session has no caller-declared range; its window grows
      // with the batches it observes.
      windowDeclared: false,
      windowFrom: batch.capturedAt,
      windowTo: batch.capturedAt,
      status: 'running',
      startedAt,
      createdAt: startedAt,
    });
    this.touch(run.id);
    return { run };
  }

  /**
   * Window update for one batch. A declared window is an observation boundary
   * chosen by the caller and never moves. A derived window (a browsing session
   * or a task started without one) starts with the first batch and then expands
   * to cover every accepted batch.
   */
  private nextRunWindow(
    run: SocialIngestRunRecord,
    batch: SocialCaptureBatchPayload,
  ): SocialIngestWindow | undefined {
    if (run.windowDeclared) {
      return undefined;
    }

    const batchWindow = captureWindowOf(batch);
    if (batchWindow === undefined) {
      return undefined;
    }
    if (run.windowFrom === undefined || run.windowTo === undefined) {
      return batchWindow;
    }

    const runFrom = timestampOf(run.windowFrom);
    const runTo = timestampOf(run.windowTo);
    if (runFrom === undefined || runTo === undefined || run.windowFrom === undefined) {
      return batchWindow;
    }
    // A derived window spans every observation the run accepted. A batch may
    // carry provenance older than the first batch's capture time, so the start
    // moves backwards as well as forwards.
    const batchFrom = timestampOf(batchWindow.from);
    const batchTo = timestampOf(batchWindow.to);
    if (batchFrom === undefined || batchTo === undefined) {
      return undefined;
    }
    const from = batchFrom < runFrom ? batchWindow.from : run.windowFrom;
    const to = batchTo > runTo ? batchWindow.to : run.windowTo;
    return from === run.windowFrom && to === run.windowTo ? undefined : { from, to };
  }

  /**
   * Applies an extension status envelope. Terminal runs are never rewritten;
   * `completed` delegates to the idempotent finalizer so a status that races
   * the done batch changes nothing.
   */
  handleStatus(payload: SocialCaptureStatus): void {
    const parsed = SocialCaptureStatusSchema.safeParse(payload);
    if (!parsed.success) {
      return;
    }
    const status = parsed.data;
    const run = this.runs.findById(status.taskId);
    if (run === undefined || isTerminalStatus(run.status)) {
      return;
    }
    this.touch(run.id);

    switch (status.status) {
      case 'accepted':
        this.runs.update(run.id, { status: 'running' });
        return;
      case 'running':
        // Progress is what the extension has seen, not what was written.
        // Persisted counts come only from accepted batches, so a progress
        // report never inflates them and an accepted batch never double-counts.
        this.runs.update(run.id, { status: 'running' });
        return;
      case 'failed':
        this.finishRun(run, 'failed', {
          ...(status.errorCode === undefined ? {} : { code: status.errorCode }),
          message: status.message ?? 'the extension reported a failed capture',
        });
        return;
      case 'completed':
        this.finalizeRun(run.id);
        return;
      case 'cancelled':
        this.finishRun(run, 'cancelled');
        return;
      default:
        return;
    }
  }

  /** Terminal transition shared by status and cancel; keeps run counts. */
  private finishRun(
    run: SocialIngestRunRecord,
    status: 'failed' | 'cancelled',
    error?: { code?: string; message: string },
  ): SocialIngestRunRecord | undefined {
    const errors =
      error === undefined
        ? jsonErrors(run.errors)
        : [
            ...jsonErrors(run.errors),
            captureErrorJson(error.code ?? 'CAPTURE_FAILED', error.message),
          ].slice(-MAX_RUN_ERRORS);
    const completed = this.runs.complete(run.id, {
      status,
      completedAt: this.timestamp(),
      errors,
      ...(error === undefined ? {} : { errorCount: run.errorCount + 1 }),
    });
    this.lastActivityByRun.delete(run.id);
    return completed;
  }

  /** Cancels a run and asks the extension to stop the matching task. */
  async cancel(runId: string): Promise<SocialIngestRunRecord> {
    const run = this.runs.findById(runId);
    if (run === undefined) {
      throw new AppError('INVALID_INPUT', `unknown social capture run: ${runId}`);
    }
    if (isTerminalStatus(run.status)) {
      return run;
    }

    const cancelled = this.finishRun(run, 'cancelled') ?? run;
    if (run.mode === 'task') {
      try {
        await this.transport.cancelTask(runId);
      } catch {
        // The run is cancelled locally even when the channel is already gone;
        // a late batch is ignored by the cancelled-run check.
      }
    }
    return cancelled;
  }

  /**
   * Finalizes a running run exactly once.
   *
   * Cohort rules: listing/product signals and comments come only from posts
   * linked to the subject; keyword/niche/opportunity/category use the run's
   * captured posts. Signals and the trend point are only written when their
   * evidence exists; a run without rows is failed, never completed.
   */
  private finalizeRun(runId: string): SocialIngestRunRecord | undefined {
    const run = this.runs.findById(runId);
    if (run === undefined || isTerminalStatus(run.status)) {
      // A terminal run never streams again; drop any stale activity entry.
      this.lastActivityByRun.delete(runId);
      return run;
    }

    const completedAt = this.timestamp();
    const subject = readRunSubject(run);
    const cohortIds = this.cohortPostIds(run, subject);
    const cohortSet = new Set(cohortIds);
    // Intentional per the subject-scoping spec: a listing/product signal may
    // only use comments on posts linked to that listing/product. Comments the
    // run captured on other posts belong to the run, not to this subject.
    const commentCohort =
      subject !== undefined && (subject.type === 'listing' || subject.type === 'product');
    const loadedPosts = this.posts
      .findByIds(cohortIds)
      .filter((post) => post.deletedAt === undefined);
    // Design §7.8: a keyword/niche/opportunity/category cohort is the run's
    // post set filtered by the run window. A declared window is a hard
    // boundary, so a post published outside it never feeds the signals.
    const postRecords = filterDeclaredWindowPosts(run, subject, loadedPosts);
    const posts = postRecords.map(toSignalPost);
    const postCohortSet = new Set(postRecords.map((post) => post.id));
    // Only a declared window that actually removed posts narrows the comment
    // cohort. Without that boundary a run-cohort subject still uses comments
    // on posts stored by an earlier run, so a comments-only capture can emit
    // a pain point.
    const declaredWindowNarrowedPosts =
      run.windowDeclared && postRecords.length < loadedPosts.length;
    const runComments = this.comments
      .listByRun(run.id)
      .filter((comment) => comment.deletedAt === undefined);
    // Listing/product comments stay scoped to the linked-post cohort. A
    // run-cohort subject with a narrowing declared window may only use
    // comments on posts that survived the window filter.
    const comments = runComments.filter((comment) => {
      if (commentCohort) {
        return cohortSet.has(comment.postId);
      }
      return declaredWindowNarrowedPosts ? postCohortSet.has(comment.postId) : true;
    });
    const snapshots = this.metrics
      .listByPostIds(postRecords.map((post) => post.id))
      .map(toMetricSnapshot);
    const evidenceByPostId: Record<string, string> = {};
    for (const post of postRecords) {
      if (post.evidenceId !== undefined) {
        evidenceByPostId[post.id] = post.evidenceId;
      }
    }

    const warnings: string[] = [];
    const window = finalizeWindow(run, posts, comments);
    const platform = runPlatform(run);
    if (subject !== undefined && window !== undefined) {
      try {
        this.ingest.computeAndStoreSignals({
          subject,
          posts,
          ...(comments.length === 0 ? {} : { comments: comments.map(toCommentSignalInput) }),
          ...(snapshots.length === 0 ? {} : { snapshots }),
          ...(Object.keys(evidenceByPostId).length === 0 ? {} : { evidenceByPostId }),
          window,
          now: completedAt,
          ...(platform === undefined ? {} : { platform }),
          onWarning: (message) => warnings.push(message),
        });
      } catch (error) {
        warnings.push(`signals skipped: ${errorMessage(error)}`);
      }
    } else if (subject === undefined) {
      warnings.push('signals skipped: the run has no subject');
    } else {
      warnings.push('signals skipped: no observation window is available');
    }

    // The trend point measures the run's own capture volume, not the subject
    // cohort: a listing run that captured a post it could not link still saw
    // one post, while a keyword run's cohort is already the run post set.
    const runPostCount = uniqueStrings(run.postIds).length;

    // Success counts the accepted rows the run wrote, not the live cohort and
    // not extension progress: a comment that was later tombstoned still made
    // the capture succeed, and a capture that streamed comments on pre-existing
    // posts still succeeded even though it added no post rows. Signals and
    // trends below still read only the live rows.
    const successRows = run.postCount + run.commentCount;

    // An empty capture with a query is still a failure; writing a "0 mentions"
    // trend point would present a failed run as a valid observation.
    if (run.query !== undefined && runPostCount > 0) {
      try {
        this.writeTrendPoint(run, runPostCount, completedAt);
      } catch (error) {
        warnings.push(`trend point skipped: ${errorMessage(error)}`);
      }
    }
    const status: SocialIngestRunStatus =
      successRows === 0 ? 'failed' : run.errorCount > 0 ? 'partial' : 'completed';
    if (successRows === 0) {
      warnings.push('capture finished without any posts or comments');
    }

    const completed = this.runs.complete(run.id, {
      status,
      completedAt,
      warnings: [...stringWarnings(run.warnings), ...warnings].slice(-MAX_RUN_WARNINGS),
    });
    this.lastActivityByRun.delete(run.id);
    return completed;
  }

  private cohortPostIds(
    run: SocialIngestRunRecord,
    subject: SocialSignalSubject | undefined,
  ): string[] {
    if (subject === undefined) {
      return uniqueStrings(run.postIds);
    }
    switch (subject.type) {
      case 'listing':
        return uniqueStrings(
          this.postListings.listByListing(subject.id).map((link) => link.postId),
        );
      case 'product': {
        const listingIds = this.listings.listByProduct(subject.id).map((listing) => listing.id);
        return uniqueStrings(
          this.postListings.listByListingIds(listingIds).map((link) => link.postId),
        );
      }
      default:
        return uniqueStrings(run.postIds);
    }
  }

  /**
   * Writes the mention-volume trend point for a query capture plus the
   * inferred evidence row that anchors it. The evidence id is deterministic on
   * the run, platform and term so a retried finalize reuses it.
   */
  private writeTrendPoint(
    run: SocialIngestRunRecord,
    uniquePosts: number,
    completedAt: string,
  ): void {
    const query = run.query?.trim();
    const platform = runPlatform(run);
    if (uniquePosts <= 0 || query === undefined || query.length === 0) {
      return;
    }
    if (platform === undefined) {
      throw new AppError('INVALID_INPUT', `capture run ${run.id} has no platform`);
    }

    const termKind = query.startsWith('#') ? 'hashtag' : 'keyword';
    const digest = sha256(`${run.id}\u0000${platform}\u0000${query}`).slice(0, 32);
    const evidenceId = `evidence-social-trend-${digest}`;
    const pointId = `social-trend-${digest}`;

    // A retry after a lost acknowledgement may find the point already stored,
    // possibly written with an earlier observedAt. Re-inserting by id would
    // conflict, and inserting evidence first would orphan it, so stop here.
    if (this.trends.findById(pointId) !== undefined) {
      return;
    }

    this.evidence.insertMany([
      {
        id: evidenceId,
        sourceType: 'inferred',
        sourceId: run.id,
        collectedAt: completedAt,
        methodology: SOCIAL_TREND_EVIDENCE_METHODOLOGY,
        normalizedValue: String(uniquePosts),
        metadata: { platform, provider: SOCIAL_CAPTURE_PROVIDER },
      },
    ]);

    this.trends.upsertPoints([
      {
        id: pointId,
        platform,
        provider: SOCIAL_CAPTURE_PROVIDER,
        term: query,
        termKind,
        observedAt: completedAt,
        value: uniquePosts,
        sourceRunId: run.id,
        evidenceId,
      },
    ]);
  }

  /**
   * Finalizes session runs that stopped sending batches.
   *
   * Status is `partial`, never `completed`: an idle timeout means the capture
   * ended without a done marker. The last activity is the in-process clock,
   * then the persisted completed/started/created timestamp after a restart.
   */
  sweepIdleSessions(now: Date = this.now()): number {
    const threshold = now.getTime() - SOCIAL_CAPTURE_IDLE_SESSION_MS;
    const completedAt = now.toISOString();
    let swept = 0;

    for (const run of this.runs.list({ status: 'running' })) {
      if (run.mode !== 'session') {
        continue;
      }
      const lastActivity = this.lastActivityAt(run);
      if (lastActivity === undefined || lastActivity > threshold) {
        continue;
      }
      this.runs.complete(run.id, {
        status: 'partial',
        completedAt,
        warnings: [
          ...stringWarnings(run.warnings),
          `session ${run.id} finalized after 30 minutes without a batch`,
        ].slice(-MAX_RUN_WARNINGS),
      });
      this.lastActivityByRun.delete(run.id);
      swept += 1;
    }

    return swept;
  }

  private lastActivityAt(run: SocialIngestRunRecord): number | undefined {
    // `windowTo` moves forward with every accepted batch, so it is the only
    // persisted activity proxy that survives a daemon restart. `startedAt` and
    // `createdAt` alone would close a session that has been streaming for more
    // than 30 minutes the moment the service starts again.
    return (
      this.lastActivityByRun.get(run.id) ??
      timestampOf(run.windowTo) ??
      timestampOf(run.completedAt) ??
      timestampOf(run.startedAt) ??
      timestampOf(run.createdAt)
    );
  }
}

/**
 * Applies the run window to a run-cohort subject.
 *
 * Listing/product cohorts are already scoped by their storage links, and a
 * derived window describes what was observed rather than a boundary. Only a
 * keyword/niche/opportunity/category cohort with a caller-declared window is
 * filtered; posts without a usable timestamp cannot prove they are inside it.
 */
function filterDeclaredWindowPosts(
  run: SocialIngestRunRecord,
  subject: SocialSignalSubject | undefined,
  posts: readonly SocialPostRecord[],
): SocialPostRecord[] {
  if (!run.windowDeclared || subject === undefined || !RUN_COHORT_SUBJECT_TYPES.has(subject.type)) {
    return [...posts];
  }
  const from = timestampOf(run.windowFrom);
  const to = timestampOf(run.windowTo);
  if (from === undefined || to === undefined) {
    return [...posts];
  }
  return posts.filter((post) => {
    const observedAt = timestampOf(post.publishedAt) ?? timestampOf(post.firstSeenAt);
    return observedAt !== undefined && observedAt >= from && observedAt <= to;
  });
}

/**
 * Signal window for finalization: the declared run window wins; otherwise the
 * observed span of the captured posts/comments, then the run timestamps.
 */
function finalizeWindow(
  run: SocialIngestRunRecord,
  posts: readonly SocialPost[],
  comments: readonly SocialCommentRecord[],
): SocialIngestWindow | undefined {
  if (run.windowFrom !== undefined && run.windowTo !== undefined) {
    const from = timestampOf(run.windowFrom);
    const to = timestampOf(run.windowTo);
    if (from !== undefined && to !== undefined && from <= to) {
      return { from: run.windowFrom, to: run.windowTo };
    }
  }

  let earliest: BoundedTimestamp | undefined;
  let latest: BoundedTimestamp | undefined;
  const consider = (value: string | undefined): void => {
    earliest = narrowTimestamp(earliest, value, 'earliest');
    latest = narrowTimestamp(latest, value, 'latest');
  };

  for (const post of posts) {
    consider(post.provenance.collectedAt);
  }
  for (const comment of comments) {
    consider(comment.collectedAt);
  }
  consider(run.startedAt ?? run.createdAt);

  return earliest === undefined || latest === undefined
    ? undefined
    : { from: earliest.value, to: latest.value };
}
