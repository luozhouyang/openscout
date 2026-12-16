import type {
  AuthState,
  CollectAction,
  CollectPlatform,
  CollectResultPayload,
  CollectionEvent,
  CollectionFailure,
  JsonObject,
  QuickCaptureRequest,
  QuickCollectPayload,
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
  SessionCollectPayload,
  TaskStatus,
} from '@product-scout/contracts';
import {
  COLLECT_PLATFORMS,
  CollectResultPayloadSchema,
  ResearchTaskInputSchema,
  SellerDetailSchema,
  buildSearchUrl,
  validateQuickCollectConsistency,
} from '@product-scout/contracts';
import {
  runDataPipeline,
  type AdapterListing,
  type PipelineDeps,
  type PipelineRawReview,
  type PipelineResult,
  type PipelineSellerDetail,
} from '@product-scout/data-engine';
import {
  CollectionChunkRepository,
  EvidenceRepository,
  ListingRepository,
  MatchRepository,
  ObservationRepository,
  TaskJobEventRepository,
  SellerRepository,
  reviews,
  type DatabaseHandle,
} from '@product-scout/database';
import { AppError, newId } from '@product-scout/shared';
import {
  DEFAULT_MAX_ATTEMPTS,
  canTransition,
  decideTaskRetry,
  type TaskRetryDecision,
  type UpdateStepInput,
} from '@product-scout/task-engine';

import type { EventBus } from '../events/event-bus.ts';
import type { RecordSearchSnapshotInput } from './keyword-service.ts';
import type { CollectedReviewBatch } from './review-analysis-service.ts';
import { toCollectionFailure } from './collection-failure.ts';
import {
  CollectionTaskReporter,
  redactTaskMessage,
  sanitizeCollectionFailure,
} from './collection-task-reporter.ts';
import { deriveCollectionOutcome } from './collection-task-outcome.ts';
import { SqliteResearchTaskStore, type ResearchTaskStore } from './research-task-store.ts';

/**
 * Collection task orchestration shared by the Electron main process and tests.
 *
 * The service owns the desktop half of the collection loop:
 *
 *   createTask (pending + steps) -> dispatch collect.task per platform
 *   extension task.accepted/progress/result/completed -> handleResult/complete
 *
 * Chunks are persisted to `collection_result_chunks` under the extension task
 * id (`<researchTaskId>::<platform>`) so the same page/chunk indexes from two
 * platforms can never collide. The original research task id is recovered from
 * the suffix for progress, completion and lookups.
 *
 * The raw payload is stored before normalization and marked processed only
 * after `runDataPipeline` succeeds. A replayed chunk is therefore a no-op, and
 * a crashed ingestion can be retried safely.
 */

export type CollectionServiceErrorCode = 'INVALID_PAYLOAD' | 'NOT_FOUND' | 'TASK_TERMINAL';

/** Outcome of a Quick Add delivery, mirrored by the `collect.quick.ack` envelope. */
export type QuickCollectOutcome =
  | { status: 'accepted'; taskId: string }
  | { status: 'already_completed'; taskId: string }
  | { status: 'rejected'; taskId: string; message: string };

/** Outcome of one user-assisted session batch, mirrored by `collect.session.ack`. */
export type SessionIngestOutcome = { status: 'accepted' };

/**
 * Review runs show a recent sample, not a platform-wide crawl.
 *
 * Etsy pages eight reviews at a time; the item budget is the real bound and
 * the page cap only keeps a broken paginator from navigating forever.
 */
const REVIEW_MAX_ITEMS = 100;
const REVIEW_MAX_PAGES = 13;

export class CollectionServiceError extends Error {
  constructor(
    readonly code: CollectionServiceErrorCode,
    message: string,
    /** True when replaying the same chunk after the cause is fixed may succeed. */
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'CollectionServiceError';
  }
}

export type CollectionTaskMode = 'start' | 'resume' | 'rerun';

export interface CollectionTransportRequest {
  taskId?: string;
  platform: CollectPlatform;
  action: CollectAction;
  query?: string;
  url: string;
  maxItems?: number;
  checkpoint?: string;
  /** Delivery semantic understood by the extension dispatcher. */
  mode?: CollectionTaskMode;
  /** Stable id echoed on task.accepted / task.failed for this delivery. */
  attemptId?: string;
  /** Desktop-side lease duration for heartbeat expiry. */
  leaseMs?: number;
  /** Set only by `rerunStep` / rerun retry; terminal extension tasks reject unmarked re-accepts. */
  rerun?: boolean;
  /**
   * Set only when retrying a blocked platform after the user handled the
   * platform block; the extension clears its persisted captcha/403 pause.
   */
  clearAttention?: boolean;
}

export interface CollectionTransportResult {
  taskId: string;
  chunkCount: number;
}

/** Acceptance envelope returned by a non-blocking extension transport. */
export interface CollectionTaskDispatchResult {
  taskId: string;
  attemptId: string;
  acceptedAt: string;
}

export interface CollectionRetryOptions {
  /** Default resume preserves the extension checkpoint and stored chunks. */
  mode?: 'resume' | 'rerun';
  /** Optional injected attempt override (kept internal for tests). */
  attemptId?: string;
}

export type CollectionControlAction = 'pause' | 'resume' | 'cancel';

/** A `collect.pause` / `collect.resume` / `collect.cancel` envelope. */
export interface CollectionControlRequest {
  /** Platform-scoped extension task id (`<researchTaskId>::<platform>`). */
  taskId: string;
  action: CollectionControlAction;
  checkpoint?: string;
}

/** Narrow interface implemented by the desktop `ExtensionGateway`. */
export interface CollectionTransport {
  /**
   * Legacy completion-oriented delivery. When `dispatchTask` is absent the
   * service still awaits `sendTask` and marks the step complete on resolve.
   */
  sendTask(request: CollectionTransportRequest): Promise<CollectionTransportResult>;
  /**
   * Non-blocking dispatch: resolves when the extension acknowledges the task
   * (`task.accepted`); completion/failure arrives later as events.
   */
  dispatchTask?(request: CollectionTransportRequest): Promise<CollectionTaskDispatchResult>;
  /**
   * Optional control channel. When absent, lifecycle intent is still persisted
   * locally and the next `sendTask`/extension recovery reconciles it.
   */
  sendControl?(request: CollectionControlRequest): Promise<void>;
}

interface SearchIngestContext {
  term: string;
  taskId: string;
  pageIndex: number;
  marketId?: string | undefined;
}

/** Listings just persisted by a search collection task. */
export interface CollectedListingBatch {
  taskId: string;
  platform: string;
  term: string;
  marketId?: string | undefined;
  listingExternalIds: string[];
}

export interface KeywordSnapshotsPort {
  recordSearchSnapshot(
    input: RecordSearchSnapshotInput,
  ): { snapshotId: string; resultCount: number } | undefined;
}

export interface CollectionServiceOptions {
  database: DatabaseHandle;
  /** Defaults to a `SqliteResearchTaskStore` over `database`. */
  taskStore?: ResearchTaskStore;
  /** Defaults to a `TaskJobEventRepository` over `database`. */
  taskEvents?: TaskJobEventRepository;
  /** Defaults to a reporter wired to the store/event repository above. */
  reporter?: CollectionTaskReporter;
  events?: EventBus;
  /**
   * Called after a search task chunk commits, so the product side can group
   * its listings and record the search term. Errors are logged, never allowed
   * to roll back an already-committed ingest.
   */
  onListingsIngested?: (batch: CollectedListingBatch) => void;
  /**
   * Called inside the ingestion transaction for a research search page that
   * carried result positions. Errors roll the chunk back.
   */
  keywordSnapshots?: KeywordSnapshotsPort;
  /**
   * Called after a review chunk commits so review analysis can be scheduled in
   * the background. Errors are logged and never roll back the ingest.
   */
  onReviewsIngested?: (batch: CollectedReviewBatch) => void;
  /** Required for `start`/`resume`; `NOT_IMPLEMENTED` is reported otherwise. */
  transport?: CollectionTransport;
  /** Override for tests or a future pipeline implementation. */
  pipeline?: (
    raw: Parameters<typeof runDataPipeline>[0],
    deps: PipelineDeps,
  ) => Promise<PipelineResult>;
  now?: () => Date;
  createId?: () => string;
}

const EXTENSION_TASK_SEPARATOR = '::';
const COLLECT_STEP_PREFIX = 'collect_marketplace:';
const DEFAULT_LEASE_MS = 60_000;
const INGESTION_FAILURE_CODE = 'INGESTION_FAILED';
const MAX_INGESTION_ATTEMPTS = DEFAULT_MAX_ATTEMPTS;
const NORMALIZE_STEP = 'normalize';
const PERSIST_STEP = 'persist';
const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set(COLLECT_PLATFORMS);

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const strings = value.filter((item): item is string => typeof item === 'string');
  return strings.length > 0 ? strings : undefined;
}

function authStateOf(value: unknown): AuthState | undefined {
  return value === 'authenticated' || value === 'anonymous' || value === 'unknown'
    ? value
    : undefined;
}

function sellerRef(value: unknown): { externalId: string; name?: string } | undefined {
  const record = asRecord(value);
  if (record === undefined || typeof record.externalId !== 'string') {
    return undefined;
  }
  return typeof record.name === 'string'
    ? { externalId: record.externalId, name: record.name }
    : { externalId: record.externalId };
}

function toAdapterListing(
  value: unknown,
  payload: CollectResultPayload,
): AdapterListing | undefined {
  const record = asRecord(value);
  if (record === undefined) {
    return undefined;
  }

  const url =
    typeof record.url === 'string' && record.url.length > 0 ? record.url : payload.pageUrl;
  const externalId = typeof record.externalId === 'string' ? record.externalId.trim() : '';
  const title = typeof record.title === 'string' ? record.title.trim() : '';
  // A listing row must have identity and a title. Seller-detail records carry
  // neither (action-less older clients) and must never fall through into a
  // fake product with an empty title.
  if (externalId.length === 0 || title.length === 0) {
    return undefined;
  }

  const searchPosition =
    typeof record.searchPosition === 'number' &&
    Number.isInteger(record.searchPosition) &&
    record.searchPosition > 0
      ? record.searchPosition
      : undefined;
  const searchResultType =
    record.searchResultType === 'organic' ||
    record.searchResultType === 'sponsored' ||
    record.searchResultType === 'unknown'
      ? record.searchResultType
      : undefined;
  const rankKind =
    record.rankKind === 'search_position' ||
    record.rankKind === 'bestseller_rank' ||
    record.rankKind === 'category_rank'
      ? record.rankKind
      : undefined;

  const images = stringArray(record.images) ?? stringArray(record.imageUrls);
  const seller = sellerRef(record.seller);
  const attributes = asRecord(record.attributes);
  const source = asRecord(record.source);
  const authState = authStateOf(payload.authState ?? source?.['authState']);
  const price = record.price;
  const priceCurrency =
    typeof price === 'object' &&
    price !== null &&
    typeof (price as { currency?: unknown }).currency === 'string'
      ? (price as { currency: string }).currency.toUpperCase()
      : undefined;
  const priceFields =
    typeof price === 'number' || typeof price === 'string'
      ? { price }
      : typeof price === 'object' &&
          price !== null &&
          typeof (price as { amount?: unknown }).amount === 'number' &&
          Number.isFinite((price as { amount: number }).amount) &&
          priceCurrency !== undefined &&
          /^[A-Z]{3}$/u.test(priceCurrency)
        ? { price: { amount: (price as { amount: number }).amount, currency: priceCurrency } }
        : {};

  return {
    platform: payload.platform,
    externalId,
    title,
    url,
    ...(typeof record.description === 'string' ? { description: record.description } : {}),
    ...priceFields,
    ...(typeof record.currency === 'string' ? { currency: record.currency } : {}),
    ...(typeof record.rating === 'number' ? { rating: record.rating } : {}),
    ...(typeof record.reviewCount === 'number' ? { reviewCount: record.reviewCount } : {}),
    ...(typeof record.category === 'string' ? { category: record.category } : {}),
    ...(searchPosition === undefined ? {} : { searchPosition }),
    ...(searchResultType === undefined ? {} : { searchResultType }),
    ...(rankKind === undefined ? {} : { rankKind }),
    ...(images === undefined ? {} : { images }),
    ...(seller === undefined ? {} : { seller }),
    ...(attributes === undefined ? {} : { attributes }),
    source: {
      sourceUrl: payload.pageUrl,
      collectedAt: payload.extractedAt,
      extractionMethod: 'extension',
      ...(authState === undefined ? {} : { authState }),
    },
  };
}

/**
 * Maps one extension review record to the pipeline's raw review shape.
 *
 * Review records carry the platform's external listing id in `listingId`, so
 * the pipeline can join them to the listing written by an earlier chunk.
 * Incomplete records fail the chunk instead of being dropped silently, so a
 * replay can fix the producer without losing the raw payload.
 */
function toRawReview(value: unknown, index: number): PipelineRawReview {
  const record = asRecord(value);
  const missing: string[] = [];

  const listingExternalId =
    typeof record?.listingId === 'string' && record.listingId.length > 0
      ? record.listingId
      : undefined;
  if (listingExternalId === undefined) {
    missing.push('listingId');
  }
  const externalId =
    typeof record?.externalId === 'string' && record.externalId.length > 0
      ? record.externalId
      : undefined;
  if (externalId === undefined) {
    missing.push('externalId');
  }
  const rating =
    typeof record?.rating === 'number' && Number.isFinite(record.rating)
      ? record.rating
      : undefined;
  if (rating === undefined) {
    missing.push('rating');
  }
  const content = typeof record?.content === 'string' ? record.content : undefined;
  if (content === undefined) {
    missing.push('content');
  }
  const createdAt = typeof record?.createdAt === 'string' ? record.createdAt : undefined;
  if (createdAt === undefined) {
    missing.push('createdAt');
  }

  if (
    listingExternalId === undefined ||
    externalId === undefined ||
    rating === undefined ||
    content === undefined ||
    createdAt === undefined
  ) {
    throw new CollectionServiceError(
      'INVALID_PAYLOAD',
      `review record ${index} is missing required fields: ${missing.join(', ')}`,
      true,
    );
  }

  return {
    listingExternalId,
    externalId,
    rating,
    content,
    createdAt,
    ...(typeof record?.language === 'string' ? { language: record.language } : {}),
    ...(typeof record?.country === 'string' ? { country: record.country } : {}),
  };
}

interface SellerDetailMapping {
  readonly detail?: PipelineSellerDetail;
  readonly warning?: string;
}

/**
 * Stable fallback id for an id-less seller record.
 *
 * Mirrors the extension's `buildEntityId` convention so a record minted here
 * and one extracted later receive the same id; the repository still dedupes by
 * platform + external id, so this only keeps the primary key deterministic.
 */
function sellerRecordId(value: unknown, platform: string, externalId: string): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return externalId.length > 0 ? `${platform}-seller-${externalId}` : undefined;
}

/**
 * Maps one extension seller record to the pipeline's seller input.
 *
 * Seller records are not listings: passing them through `toAdapterListing`
 * would persist the shop URL/name as a fake product and drop country, listing
 * count and rating. Invalid records are skipped with a warning so one broken
 * record cannot fail the chunk or leak into `platform_listings`.
 */
function toSellerDetail(value: unknown, payload: CollectResultPayload): SellerDetailMapping {
  const record = asRecord(value);
  if (record === undefined) {
    return { warning: 'record is not an object' };
  }

  const platform = payload.platform;
  const externalId = typeof record.externalId === 'string' ? record.externalId.trim() : '';
  const id = sellerRecordId(record.id, platform, externalId);

  const parsed = SellerDetailSchema.safeParse({
    platform,
    externalId,
    metadata: asRecord(record.metadata) ?? {},
    ...(id === undefined ? {} : { id }),
    ...(typeof record.name === 'string' ? { name: record.name } : {}),
    ...(typeof record.country === 'string' ? { country: record.country } : {}),
    ...(typeof record.shopUrl === 'string' ? { shopUrl: record.shopUrl } : {}),
    ...(typeof record.logoUrl === 'string' ? { logoUrl: record.logoUrl } : {}),
    ...(typeof record.bannerUrl === 'string' ? { bannerUrl: record.bannerUrl } : {}),
    ...(typeof record.description === 'string' ? { description: record.description } : {}),
    ...(typeof record.announcement === 'string' ? { announcement: record.announcement } : {}),
    ...(typeof record.location === 'string' ? { location: record.location } : {}),
    ...(typeof record.currency === 'string' ? { currency: record.currency } : {}),
    ...(typeof record.salesCount === 'number' ? { salesCount: record.salesCount } : {}),
    ...(typeof record.reviewCount === 'number' ? { reviewCount: record.reviewCount } : {}),
    ...(typeof record.rating === 'number' ? { rating: record.rating } : {}),
    ...(typeof record.followerCount === 'number' ? { followerCount: record.followerCount } : {}),
    ...(typeof record.listingCount === 'number' ? { listingCount: record.listingCount } : {}),
    ...(typeof record.joinedYear === 'number' ? { joinedYear: record.joinedYear } : {}),
    ...(typeof record.profileUpdatedAt === 'string'
      ? { profileUpdatedAt: record.profileUpdatedAt }
      : {}),
  });

  if (!parsed.success) {
    const reason = parsed.error.issues
      .map((issue) =>
        issue.path.length === 0 ? issue.message : `${issue.path.join('.')}: ${issue.message}`,
      )
      .join('; ');
    return { warning: reason };
  }

  const detail = parsed.data;
  return {
    detail: {
      id: detail.id,
      platform: detail.platform,
      externalId: detail.externalId,
      metadata: detail.metadata,
      ...(detail.name === undefined ? {} : { name: detail.name }),
      ...(detail.country === undefined ? {} : { country: detail.country }),
      ...(detail.shopUrl === undefined ? {} : { shopUrl: detail.shopUrl }),
      ...(detail.logoUrl === undefined ? {} : { logoUrl: detail.logoUrl }),
      ...(detail.bannerUrl === undefined ? {} : { bannerUrl: detail.bannerUrl }),
      ...(detail.description === undefined ? {} : { description: detail.description }),
      ...(detail.announcement === undefined ? {} : { announcement: detail.announcement }),
      ...(detail.location === undefined ? {} : { location: detail.location }),
      ...(detail.currency === undefined ? {} : { currency: detail.currency }),
      ...(detail.salesCount === undefined ? {} : { salesCount: detail.salesCount }),
      ...(detail.reviewCount === undefined ? {} : { reviewCount: detail.reviewCount }),
      ...(detail.rating === undefined ? {} : { rating: detail.rating }),
      ...(detail.followerCount === undefined ? {} : { followerCount: detail.followerCount }),
      ...(detail.listingCount === undefined ? {} : { listingCount: detail.listingCount }),
      ...(detail.joinedYear === undefined ? {} : { joinedYear: detail.joinedYear }),
      ...(detail.profileUpdatedAt === undefined
        ? {}
        : { profileUpdatedAt: detail.profileUpdatedAt }),
    },
  };
}

function collectedMessage(
  action: CollectAction | undefined,
  count: number,
  warnings: readonly string[],
): string {
  const label = action === 'seller_detail' ? (count === 1 ? 'seller' : 'sellers') : 'records';
  const summary = `Collected ${count} ${label}`;
  if (warnings.length === 0) {
    return summary;
  }
  return `${summary}; ${warnings.length} warning${warnings.length === 1 ? '' : 's'}: ${warnings.join('; ')}`;
}

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

export function extensionTaskId(researchTaskId: string, platform: string): string {
  return `${researchTaskId}${EXTENSION_TASK_SEPARATOR}${platform}`;
}

export function researchTaskIdOf(taskId: string): string {
  const index = taskId.lastIndexOf(EXTENSION_TASK_SEPARATOR);
  return index > 0 ? taskId.slice(0, index) : taskId;
}

export function platformOfExtensionTask(taskId: string): string | undefined {
  const index = taskId.lastIndexOf(EXTENSION_TASK_SEPARATOR);
  return index > 0 && index + EXTENSION_TASK_SEPARATOR.length < taskId.length
    ? taskId.slice(index + EXTENSION_TASK_SEPARATOR.length)
    : undefined;
}

/**
 * True for research tasks created by user-assisted capture sessions.
 *
 * Session tasks are driven by `collect.session` batches from the extension,
 * never by TaskDispatcher, and they may accept late batches after completion.
 */
export function isSessionTaskId(taskId: string): boolean {
  return taskId.startsWith('session:');
}

export function searchUrlFor(platform: string, goal: string): string {
  const normalized = platform.trim().toLowerCase();
  if (!SUPPORTED_PLATFORMS.has(normalized)) {
    throw new AppError('CONNECTOR_UNSUPPORTED', `Unsupported collection platform: ${platform}`);
  }
  return buildSearchUrl(normalized as CollectPlatform, goal);
}

export class CollectionService {
  private readonly database: DatabaseHandle;
  private readonly taskStore: ResearchTaskStore;
  private readonly bus: EventBus | undefined;
  private readonly transport: CollectionTransport | undefined;
  private readonly onListingsIngested: ((batch: CollectedListingBatch) => void) | undefined;
  private readonly onReviewsIngested: ((batch: CollectedReviewBatch) => void) | undefined;
  private readonly keywordSnapshots: KeywordSnapshotsPort | undefined;
  private readonly runPipeline: NonNullable<CollectionServiceOptions['pipeline']>;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly chunks: CollectionChunkRepository;
  private readonly reporter: CollectionTaskReporter;
  /** Steps whose next dispatch must also clear the extension's platform pause. */
  private readonly attentionRetries = new Set<string>();
  /** Tasks that asked for a dispatch while an earlier dispatch loop was running. */
  private readonly redispatchRequested = new Set<string>();
  /** Steps whose next dispatch should resume from the extension checkpoint. */
  private readonly resumeSteps = new Set<string>();
  /** Steps whose next dispatch is an explicit full rerun. */
  private readonly rerunSteps = new Set<string>();
  /** Wake-up timers for `retry_scheduled` task due times. */
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Wake-up timers for replaying unprocessed chunks after an ingestion failure. */
  private readonly ingestionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Completion signals received while a chunk for the same extension task is
   * still unprocessed or an ingestion replay is pending. They are replayed once
   * ingestion recovers instead of completing over an unprocessed chunk.
   */
  private readonly deferredCompletions = new Set<string>();
  private replayInFlight: Promise<void> | undefined;
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly inFlightChunks = new Map<string, Promise<void>>();
  private ingestionQueue: Promise<unknown> = Promise.resolve();
  /**
   * Serializes Quick Add deliveries independently of `ingestionQueue`.
   *
   * `handleResult` participates in `ingestionQueue`; wrapping `ingestQuickCollect`
   * in that same queue and awaiting `handleResult` would deadlock, so the whole
   * quick-add decision/ingest sequence gets its own serialization instead.
   */
  private quickIngestQueue: Promise<unknown> = Promise.resolve();

  constructor(options: CollectionServiceOptions) {
    this.database = options.database;
    this.taskStore = options.taskStore ?? new SqliteResearchTaskStore(options.database.db);
    this.bus = options.events;
    this.transport = options.transport;
    this.onListingsIngested = options.onListingsIngested;
    this.onReviewsIngested = options.onReviewsIngested;
    this.keywordSnapshots = options.keywordSnapshots;
    this.runPipeline = options.pipeline ?? runDataPipeline;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? newId;
    this.chunks = new CollectionChunkRepository(options.database.db);
    const taskEvents = options.taskEvents ?? new TaskJobEventRepository(options.database.db);
    this.reporter =
      options.reporter ??
      new CollectionTaskReporter({
        tasks: this.taskStore,
        taskEvents,
        ...(this.bus === undefined ? {} : { events: this.bus }),
        now: this.now,
        createId: this.createId,
      });
  }

  get events(): EventBus | undefined {
    return this.bus;
  }

  async createTask(input: ResearchTaskInput): Promise<ResearchTask> {
    const parsed = ResearchTaskInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new AppError('INVALID_INPUT', `invalid research task input: ${parsed.error.message}`);
    }

    const platforms = [
      ...new Set(
        parsed.data.platforms.map((platform) => platform.trim().toLowerCase()).filter(Boolean),
      ),
    ];
    if (platforms.length === 0) {
      throw new AppError('INVALID_INPUT', 'a research task needs at least one platform');
    }
    for (const platform of platforms) {
      if (!SUPPORTED_PLATFORMS.has(platform)) {
        throw new AppError(
          'CONNECTOR_UNSUPPORTED',
          `Unsupported collection platform: ${platform}`,
          { context: { platform, supported: [...SUPPORTED_PLATFORMS] } },
        );
      }
    }

    const taskId = this.createId();
    const createdAt = this.timestamp();
    const task = this.taskStore.createTask({
      id: taskId,
      name: parsed.data.goal,
      status: 'pending',
      input: { ...parsed.data, platforms },
      platforms,
      progress: 0,
      createdAt,
    });

    for (const platform of platforms) {
      this.taskStore.createStep({
        id: this.createId(),
        taskId,
        name: `${COLLECT_STEP_PREFIX}${platform}`,
        status: 'pending',
        input: {
          platform,
          goal: parsed.data.goal,
          ...(parsed.data.mode === undefined ? {} : { mode: parsed.data.mode }),
          ...(parsed.data.url === undefined ? {} : { url: parsed.data.url }),
        },
        createdAt,
      });
    }
    for (const name of [NORMALIZE_STEP, PERSIST_STEP]) {
      this.taskStore.createStep({
        id: this.createId(),
        taskId,
        name,
        status: 'pending',
        createdAt,
      });
    }

    this.reporter.append(taskId, {
      at: createdAt,
      level: 'info',
      type: 'created',
      message: 'Task created',
      stage: 'created',
      data: { platforms },
    });
    this.emitTaskUpdated(task);
    return task;
  }

  /**
   * Marks the task running and starts dispatching its collection steps.
   *
   * The method returns as soon as the task is persisted; collection continues
   * in the background. `whenIdle(taskId)` can be awaited by tests or shutdown
   * code that needs to know the dispatch loop has settled.
   */
  async start(taskId: string): Promise<ResearchTask> {
    if (this.transport === undefined) {
      throw new AppError(
        'NOT_IMPLEMENTED',
        'Collection transport is not configured; connect the browser extension channel',
      );
    }

    const task = this.requireTask(taskId);
    if (isSessionTaskId(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'session capture tasks are driven by collect.session, not collect.task',
      );
    }
    if (TERMINAL_STATUSES.has(task.status)) {
      throw new AppError('INVALID_INPUT', `cannot start a ${task.status} research task`);
    }

    const resetSteps =
      task.status === 'blocked' || task.status === 'retry_scheduled' || task.status === 'paused';
    const ingestionExtensions = this.ingestionRetryExtensionTasks(taskId);
    if (resetSteps) {
      this.resetRetryableStepsForResume(taskId);
    }

    const startedAt = task.startedAt ?? this.timestamp();
    this.clearRetryTimer(taskId);
    if (ingestionExtensions.length > 0) {
      // An ingestion retry is a local chunk replay (extension stays paused),
      // never a fresh collect.task dispatch. Keep the failure diagnostics until
      // the replay actually succeeds.
      if (task.status === 'paused') {
        const promoted = this.updateTask(taskId, {
          status: 'running',
          startedAt,
          ...(task.nextAttemptAt === undefined ? {} : { nextAttemptAt: null }),
        });
        this.emitTaskUpdated(promoted);
      }
      await this.triggerIngestionReplay(ingestionExtensions);
      const dispatchable = this.taskStore
        .listSteps(taskId)
        .some(
          (step) =>
            step.name.startsWith(COLLECT_STEP_PREFIX) &&
            (step.status === 'pending' || step.status === 'waiting_for_browser'),
        );
      const currentTask = this.taskStore.getTask(taskId) ?? task;
      if (!dispatchable) {
        return currentTask;
      }
      if (currentTask.status !== 'running') {
        const promoted = this.updateTask(taskId, {
          status: 'running',
          startedAt: currentTask.startedAt ?? startedAt,
          ...(currentTask.nextAttemptAt === undefined ? {} : { nextAttemptAt: null }),
        });
        this.emitTaskUpdated(promoted);
      }
      this.emitProgress(taskId, currentTask.progress, 'Collecting marketplace pages');
      this.ensureDispatch(taskId);
      return this.taskStore.getTask(taskId) ?? currentTask;
    }

    const patch: Parameters<ResearchTaskStore['updateTask']>[1] = {
      status: 'running',
      startedAt,
    };
    if (task.nextAttemptAt !== undefined || resetSteps) {
      patch.nextAttemptAt = null;
    }
    if (resetSteps) {
      patch.lastFailure = null;
      patch.lastStage = null;
    }
    const updated = task.status === 'running' ? task : this.updateTask(taskId, patch);

    this.emitTaskUpdated(updated);
    this.emitProgress(taskId, updated.progress, 'Collecting marketplace pages');
    this.ensureDispatch(taskId);

    return updated;
  }

  /**
   * Re-dispatches tasks parked in `waiting_for_browser` after the browser extension
   * reconnects. Extension task ids are stable, so re-sending is idempotent on
   * the extension side. Also requeues `retry_scheduled` tasks whose due time
   * has arrived.
   */
  async retryWaitingTasks(): Promise<string[]> {
    if (this.transport === undefined) {
      return [];
    }

    const resumed: string[] = [];
    for (const task of this.taskStore.listRunnableTasks(1_000)) {
      if (task.status !== 'waiting_for_browser' || isSessionTaskId(task.id)) {
        continue;
      }

      this.clearRetryTimer(task.id);
      const updated = this.updateTask(task.id, {
        status: 'running',
        startedAt: task.startedAt ?? this.timestamp(),
        ...(task.nextAttemptAt === undefined ? {} : { nextAttemptAt: null }),
      });
      this.reporter.append(task.id, {
        level: 'info',
        type: 'resumed',
        message: 'Browser reconnected; resuming collection',
        stage: 'browser',
      });
      this.emitTaskUpdated(updated);
      this.emitProgress(task.id, updated.progress, 'Browser reconnected; resuming collection');
      this.ensureDispatch(task.id);
      resumed.push(task.id);
    }

    const retried = await this.requeueRetryTasks();
    return [...new Set([...resumed, ...retried])];
  }

  /**
   * Transitions due `retry_scheduled` tasks (or running tasks with a scheduled
   * platform retry) back to running and dispatches only the due platforms.
   * Safe to call on startup, on extension reconnect and from timers.
   */
  async requeueRetryTasks(): Promise<string[]> {
    if (this.transport === undefined) {
      return [];
    }

    const nowMs = this.now().getTime();
    const requeued: string[] = [];
    const dueIngestionReplays: string[] = [];
    for (const task of this.taskStore.listRunnableTasks(1_000)) {
      if (isSessionTaskId(task.id)) {
        continue;
      }
      if (task.status !== 'retry_scheduled' && task.status !== 'running') {
        continue;
      }

      const steps = this.taskStore.listSteps(task.id);
      const collectSteps = steps.filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));
      const retrySteps = collectSteps.filter((step) => step.status === 'retry_scheduled');
      if (task.status === 'running' && retrySteps.length === 0) {
        continue;
      }

      // Ingestion retries are local chunk replays, never collect.task
      // dispatches: never reset their step/failure diagnostics or send the
      // extension a fresh task. Re-arm or trigger the replay instead.
      const ingestionRetrySteps = retrySteps.filter((step) => this.isIngestionStep(step));
      const dispatchRetrySteps = retrySteps.filter((step) => !this.isIngestionStep(step));
      const candidates =
        retrySteps.length > 0
          ? dispatchRetrySteps
          : collectSteps.filter(
              (step) => step.status === 'pending' || step.status === 'waiting_for_browser',
            );

      if (task.nextAttemptAt !== undefined) {
        const dueAt = Date.parse(task.nextAttemptAt);
        if (Number.isFinite(dueAt) && dueAt > nowMs) {
          // Make sure a persisted retry_scheduled task that survived a restart
          // (or whose timer already fired early) still has a wake-up timer.
          for (const step of ingestionRetrySteps) {
            this.scheduleIngestionRetry(
              this.extensionTaskForStep(task.id, step),
              task.nextAttemptAt,
            );
          }
          if (candidates.length > 0) {
            this.scheduleRetryTimer(task.id, task.nextAttemptAt);
          } else {
            this.clearRetryTimer(task.id);
          }
          continue;
        }
      }

      for (const step of ingestionRetrySteps) {
        dueIngestionReplays.push(this.extensionTaskForStep(task.id, step));
      }

      if (candidates.length === 0) {
        if (ingestionRetrySteps.length > 0) {
          this.clearRetryTimer(task.id);
        }
        continue;
      }

      this.clearRetryTimer(task.id);
      for (const step of candidates) {
        if (step.status === 'retry_scheduled') {
          // Step retry_scheduled -> pending is an administrative reset; the
          // task state machine has no such edge for steps.
          this.database.sqlite
            .prepare(
              `UPDATE task_job_steps
                  SET status = 'pending',
                      started_at = NULL,
                      completed_at = NULL,
                      error = NULL,
                      error_code = NULL,
                      failure_json = NULL,
                      output_json = NULL
                WHERE id = ? AND status = 'retry_scheduled'`,
            )
            .run(step.id);
        }
        this.resumeSteps.add(step.id);
      }

      if (ingestionRetrySteps.length === 0) {
        this.reporter.clearFailure(task.id, 'running');
      } else {
        const current = this.taskStore.getTask(task.id);
        if (current !== undefined && current.status !== 'running') {
          const updated = this.updateTask(task.id, {
            status: 'running',
            startedAt: current.startedAt ?? this.timestamp(),
            ...(current.nextAttemptAt === undefined ? {} : { nextAttemptAt: null }),
          });
          this.emitTaskUpdated(updated);
        }
      }
      this.ensureDispatch(task.id);
      requeued.push(task.id);
    }

    if (dueIngestionReplays.length > 0) {
      await this.triggerIngestionReplay([...new Set(dueIngestionReplays)]);
    }

    return requeued;
  }

  /**
   * Startup reconciliation. A task left `running` by a crash has its running
   * steps requeued and is moved to `retry_scheduled` so transient
   * interruptions recover automatically instead of requiring a manual resume.
   * `waiting_for_browser` tasks are retried on the first extension envelope
   * instead of being failed.
   */
  recoverInterruptedTasks(): string[] {
    const recoveredTasks: string[] = [];

    for (const task of this.taskStore.listRunnableTasks(1_000)) {
      // A session is driven by user browsing and extension batches, not by a
      // dispatch loop. Pausing it would make the next done marker unable to
      // finish the task, and a resume would wrongly dispatch collect.task.
      if (isSessionTaskId(task.id)) {
        continue;
      }
      if (task.status === 'retry_scheduled') {
        // Re-arm wake-ups for scheduled retries left over from a previous run.
        // Ingestion retries re-arm the chunk replay timer, not a dispatch.
        const steps = this.taskStore.listSteps(task.id);
        const collectSteps = steps.filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));
        const ingestionSteps = collectSteps.filter(
          (step) => step.status === 'retry_scheduled' && this.isIngestionStep(step),
        );
        const dispatchRetrySteps = collectSteps.filter(
          (step) => step.status === 'retry_scheduled' && !this.isIngestionStep(step),
        );
        const wakeAt = task.nextAttemptAt ?? this.timestamp();
        for (const step of ingestionSteps) {
          this.scheduleIngestionRetry(this.extensionTaskForStep(task.id, step), wakeAt);
        }
        if (dispatchRetrySteps.length > 0 || ingestionSteps.length === 0) {
          this.scheduleRetryTimer(task.id, wakeAt);
        }
        continue;
      }
      if (task.status !== 'running') {
        continue;
      }

      const recovered = this.taskStore.recoverTask(task.id, {
        scheduleRetry: true,
        now: this.now(),
      });
      const updated = this.taskStore.getTask(task.id);
      if (updated === undefined) {
        continue;
      }

      if (updated.status === 'retry_scheduled') {
        for (const stepId of recovered.requeuedStepIds) {
          this.resumeSteps.add(stepId);
        }
        const attempt = (task.attemptCount ?? 0) + 1;
        const nextAttemptAt =
          updated.nextAttemptAt ?? new Date(this.now().getTime() + 1_000).toISOString();
        const baseFailure: CollectionFailure = task.lastFailure ?? {
          code: 'BROWSER_DISCONNECTED',
          kind: 'transient',
          message: 'Collection task was interrupted while running',
          stage: 'recovery',
          retryable: true,
          attempt: 1,
        };
        const failure: CollectionFailure = {
          ...baseFailure,
          attempt:
            task.lastFailure === undefined
              ? attempt
              : Math.max(1, baseFailure.attempt, task.attemptCount ?? 0),
        };
        this.reporter.markRetryScheduled(task.id, failure, nextAttemptAt);
        this.scheduleRetryTimer(task.id, nextAttemptAt);
        recoveredTasks.push(task.id);
      } else if (recovered.paused) {
        this.emitTaskUpdated(updated);
        this.emitProgress(
          task.id,
          updated.progress,
          'Recovered an interrupted collection task; resume when ready',
        );
        recoveredTasks.push(task.id);
      }
    }

    return recoveredTasks;
  }

  /** Resolves when the background dispatch loop for a task has settled. */
  async whenIdle(taskId: string): Promise<void> {
    for (;;) {
      const pending = this.inFlight.get(taskId);
      if (pending === undefined) {
        return;
      }
      await pending;
    }
  }

  /** Waits for every dispatch loop and in-flight chunk; used before closing. */
  async whenAllIdle(): Promise<void> {
    await Promise.allSettled([...this.inFlight.values(), ...this.inFlightChunks.values()]);
  }

  async pause(taskId: string): Promise<ResearchTask> {
    const task = this.requireTask(taskId);
    if (isSessionTaskId(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'a session capture cannot be paused; stop capture in the browser instead',
      );
    }
    if (task.status === 'paused') {
      return task;
    }
    if (
      task.status !== 'running' &&
      task.status !== 'waiting_for_browser' &&
      task.status !== 'retry_scheduled' &&
      task.status !== 'blocked'
    ) {
      throw new AppError(
        'INVALID_INPUT',
        `cannot pause a task in status ${task.status}; cancel a queued task instead`,
      );
    }

    // Persist intent first so a crash before the envelope is delivered still
    // leaves the task paused and resumable.
    this.clearRetryTimer(taskId);
    this.clearIngestionTimersForTask(taskId);
    const paused = this.updateTask(taskId, { status: 'paused' });
    this.reporter.append(taskId, {
      level: 'info',
      type: 'progress',
      message: 'Collection paused',
      stage: 'pause',
    });
    this.emitTaskUpdated(paused);
    this.emitProgress(taskId, paused.progress, 'Collection paused');
    await this.sendControls(taskId, 'pause');
    return paused;
  }

  async resume(taskId: string): Promise<ResearchTask> {
    const task = this.requireTask(taskId);
    if (isSessionTaskId(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'a session capture is resumed by its next collect.session batch, not by collect.task',
      );
    }
    if (task.status === 'running') {
      return task;
    }
    if (task.status !== 'paused') {
      throw new AppError('INVALID_INPUT', `cannot resume a task in status ${task.status}`);
    }
    if (this.transport === undefined) {
      throw new AppError(
        'NOT_IMPLEMENTED',
        'Collection transport is not configured; connect the browser extension channel',
      );
    }

    this.clearRetryTimer(taskId);
    const ingestionExtensions = this.ingestionRetryExtensionTasks(taskId);
    if (ingestionExtensions.length > 0) {
      // Reset only dispatchable retry/blocked steps; an ingestion failure step
      // waits for a local chunk replay and must keep its diagnostics and the
      // extension paused until that replay succeeds.
      this.resetRetryableStepsForResume(taskId);
      const runningTask = this.updateTask(taskId, {
        status: 'running',
        startedAt: task.startedAt ?? this.timestamp(),
        ...(task.nextAttemptAt === undefined ? {} : { nextAttemptAt: null }),
      });
      this.reporter.append(taskId, {
        level: 'info',
        type: 'resumed',
        message: 'Collection resumed',
        stage: 'resume',
      });
      this.emitTaskUpdated(runningTask);
      this.emitProgress(taskId, runningTask.progress, 'Collection resumed');
      const ingestionPlatforms = new Set(
        ingestionExtensions
          .map((extensionTask) => platformOfExtensionTask(extensionTask))
          .filter((platform): platform is string => platform !== undefined),
      );
      const resumablePlatforms = this.activeCollectPlatforms(taskId).filter(
        (platform) => !ingestionPlatforms.has(platform),
      );
      if (resumablePlatforms.length > 0) {
        await this.sendControls(taskId, 'resume', resumablePlatforms);
      }
      await this.triggerIngestionReplay(ingestionExtensions);
      this.ensureDispatch(taskId);
      return this.taskStore.getTask(taskId) ?? runningTask;
    }

    // A task paused while a platform was blocked or waiting for retry keeps
    // that step status. Reset those steps administratively so the dispatch
    // loop picks them up again; blocked platforms need clearAttention.
    this.resetRetryableStepsForResume(taskId);
    const resumed =
      this.reporter.clearFailure(taskId, 'running') ??
      this.updateTask(taskId, {
        status: 'running',
        startedAt: task.startedAt ?? this.timestamp(),
      });
    // The extension's persisted cursor is authoritative and fresher than any
    // desktop copy (it commits before/after every page), so no checkpoint is
    // forced from here; `collect.resume` lets the extension continue from it.
    await this.sendControls(taskId, 'resume');
    this.ensureDispatch(taskId);
    return resumed;
  }

  async cancel(taskId: string): Promise<ResearchTask> {
    const task = this.requireTask(taskId);
    if (TERMINAL_STATUSES.has(task.status)) {
      return task;
    }

    // Capture the platforms before their steps become terminal; the extension
    // must receive collect.cancel even though the local rows are cancelled.
    const platforms = this.activeCollectPlatforms(taskId);
    this.clearRetryTimer(taskId);
    this.clearIngestionTimersForTask(taskId);
    this.clearDeferredCompletionsForTask(taskId);
    const cancelled =
      this.reporter.clearFailure(taskId, 'cancelled') ??
      this.updateTask(taskId, {
        status: 'cancelled',
        completedAt: this.timestamp(),
      });
    for (const step of this.taskStore.listSteps(taskId)) {
      if (!TERMINAL_STATUSES.has(step.status)) {
        this.taskStore.updateStep(step.id, {
          status: 'cancelled',
          completedAt: this.timestamp(),
        });
      }
    }

    await this.sendControls(taskId, 'cancel', platforms);
    return cancelled;
  }

  /**
   * Rebuilds one failed/completed step without touching its siblings.
   *
   * Terminal tasks are reset to `running` through the administrative SQL path
   * (the state machine deliberately has no terminal -> running edge). A rerun
   * purges the platform's raw chunks so the new pass cannot replay stale rows.
   */
  rerunStep(taskId: string, stepId: string): ResearchTaskStep {
    const task = this.requireTask(taskId);
    if (isSessionTaskId(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'session capture steps cannot be rerun; start a new capture session instead',
      );
    }
    const step = this.taskStore.listSteps(taskId).find((candidate) => candidate.id === stepId);
    if (step === undefined) {
      throw new AppError('INVALID_INPUT', `research step not found: ${stepId}`, {
        context: { reason: 'not_found', taskId, stepId },
      });
    }
    if (step.status !== 'failed' && step.status !== 'completed') {
      throw new AppError(
        'INVALID_INPUT',
        `only failed or completed steps can be rerun (step "${step.name}" is ${step.status})`,
      );
    }
    if (this.inFlight.has(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'cannot rerun a step while the task is still collecting; pause or cancel it first',
      );
    }

    const collectSteps = this.taskStore
      .listSteps(taskId)
      .filter((candidate) => candidate.name.startsWith(COLLECT_STEP_PREFIX));
    const isCollectStep = step.name.startsWith(COLLECT_STEP_PREFIX);
    if (!isCollectStep && !collectSteps.every((candidate) => candidate.status === 'completed')) {
      throw new AppError(
        'INVALID_INPUT',
        `cannot rerun "${step.name}" before every collection step completed`,
      );
    }

    const now = this.timestamp();
    this.clearRetryTimer(taskId);
    if (TERMINAL_STATUSES.has(task.status)) {
      this.database.sqlite
        .prepare(
          `UPDATE task_jobs
              SET status = 'running',
                  completed_at = NULL,
                  started_at = COALESCE(started_at, ?)
            WHERE id = ? AND kind = 'research.collection'`,
        )
        .run(now, taskId);
    }
    this.reporter.clearFailure(taskId, 'running');
    this.updateTask(taskId, { attemptCount: 0 });

    this.database.sqlite
      .prepare(
        `UPDATE task_job_steps
            SET status = 'pending',
                started_at = NULL,
                completed_at = NULL,
                error = NULL,
                error_code = NULL,
                failure_json = NULL,
                output_json = NULL,
                retry_count = retry_count + 1
          WHERE id = ? AND status IN ('failed', 'completed')`,
      )
      .run(stepId);

    if (isCollectStep) {
      const platform = step.name.slice(COLLECT_STEP_PREFIX.length);
      const extensionTask = extensionTaskId(taskId, platform);
      this.chunks.purgeByTask(extensionTask);
      this.clearIngestionTimer(extensionTask);
      this.deferredCompletions.delete(extensionTask);
      this.rerunSteps.add(stepId);
      this.resumeSteps.delete(stepId);
    }

    this.reporter.progress(taskId, `Rerunning step ${step.name}`, step.name);
    this.ensureDispatch(taskId);

    const rerun = this.taskStore.listSteps(taskId).find((candidate) => candidate.id === stepId);
    if (rerun === undefined) {
      throw new AppError('INTERNAL_ERROR', `research step disappeared after rerun: ${stepId}`);
    }
    return rerun;
  }

  /**
   * Retries failed / blocked / retry_scheduled / waiting_for_browser tasks.
   *
   * Default `resume` preserves the extension checkpoint and stored chunks;
   * only an explicit `rerun` purges chunks for the retried platforms. Completed
   * sibling platform steps are never rerun. A blocked platform state adds
   * `clearAttention` to the next `collect.task` so the extension clears its
   * persisted captcha/403 pause before collecting.
   */
  async retry(taskId: string, options: CollectionRetryOptions = {}): Promise<ResearchTask> {
    const task = this.requireTask(taskId);
    if (isSessionTaskId(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'session captures cannot be retried; start a new capture instead',
      );
    }
    const retryableTaskStatuses: ReadonlySet<TaskStatus> = new Set([
      'failed',
      'blocked',
      'retry_scheduled',
      'waiting_for_browser',
      'partial',
    ]);
    if (!retryableTaskStatuses.has(task.status)) {
      throw new AppError('INVALID_INPUT', `cannot retry a ${task.status} research task`);
    }
    if (this.inFlight.has(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'cannot retry a task while it is still collecting; pause or cancel it first',
      );
    }

    const mode = options.mode ?? 'resume';
    if (mode !== 'resume' && mode !== 'rerun') {
      throw new AppError('INVALID_INPUT', `unsupported retry mode: ${String(mode)}`);
    }

    const retryableStepStatuses: ReadonlySet<TaskStatus> = new Set([
      'failed',
      'blocked',
      'retry_scheduled',
      'waiting_for_browser',
    ]);
    const collectSteps = this.taskStore
      .listSteps(taskId)
      .filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));
    const retryableSteps = collectSteps.filter(
      (step) =>
        retryableStepStatuses.has(step.status) ||
        (task.status === 'retry_scheduled' && step.status === 'pending'),
    );
    if (retryableSteps.length === 0) {
      throw new AppError(
        'INVALID_INPUT',
        'the task has no failed, blocked, scheduled or waiting collection step to retry',
      );
    }

    const now = this.timestamp();
    this.clearRetryTimer(taskId);

    const ingestionSteps = retryableSteps.filter((step) => this.isIngestionStep(step));
    const dispatchSteps = retryableSteps.filter((step) => !this.isIngestionStep(step));
    const ingestionExtensions = [
      ...new Set(ingestionSteps.map((step) => this.extensionTaskForStep(taskId, step))),
    ];

    if (dispatchSteps.length === 0 && ingestionExtensions.length > 0) {
      // Retrying an ingestion failure is a local chunk replay; never reset the
      // failed step or clear its diagnostics until the replay succeeds.
      await this.triggerIngestionReplay(ingestionExtensions);
      const refreshed = this.taskStore.getTask(taskId);
      if (refreshed === undefined) {
        throw new AppError('INTERNAL_ERROR', `research task disappeared after retry: ${taskId}`);
      }
      return refreshed;
    }

    // Terminal failed/partial tasks have no state-machine edge back to
    // running; use the same administrative SQL path as `rerunStep`.
    // Non-terminal statuses go through the reporter's legal transition.
    if (task.status === 'failed' || task.status === 'partial') {
      this.database.sqlite
        .prepare(
          `UPDATE task_jobs
              SET status = 'running',
                  completed_at = NULL,
                  started_at = COALESCE(started_at, ?)
            WHERE id = ? AND kind = 'research.collection'`,
        )
        .run(now, taskId);
    }
    if (ingestionExtensions.length === 0) {
      this.reporter.clearFailure(taskId, 'running');
      this.updateTask(taskId, { attemptCount: 0 });
    } else {
      const current = this.taskStore.getTask(taskId);
      if (current !== undefined && current.status !== 'running') {
        const promoted = this.updateTask(taskId, {
          status: 'running',
          startedAt: current.startedAt ?? now,
        });
        this.emitTaskUpdated(promoted);
      }
    }

    for (const step of dispatchSteps) {
      this.database.sqlite
        .prepare(
          `UPDATE task_job_steps
              SET status = 'pending',
                  started_at = NULL,
                  completed_at = NULL,
                  error = NULL,
                  error_code = NULL,
                  failure_json = NULL,
                  output_json = NULL,
                  retry_count = retry_count + 1
            WHERE id = ? AND status IN ('failed', 'blocked', 'retry_scheduled', 'waiting_for_browser', 'pending')`,
        )
        .run(step.id);

      if (task.status === 'blocked' || step.status === 'blocked') {
        this.attentionRetries.add(step.id);
      }
      if (mode === 'rerun') {
        const platform = step.name.slice(COLLECT_STEP_PREFIX.length);
        this.chunks.purgeByTask(extensionTaskId(taskId, platform));
        this.rerunSteps.add(step.id);
        this.resumeSteps.delete(step.id);
      } else {
        this.resumeSteps.add(step.id);
        this.rerunSteps.delete(step.id);
      }
    }

    if (ingestionExtensions.length > 0) {
      await this.triggerIngestionReplay(ingestionExtensions);
    }

    const message =
      mode === 'rerun'
        ? 'Rerunning collection from start'
        : task.status === 'blocked'
          ? 'Retrying after the platform block was handled'
          : 'Retrying collection from checkpoint';
    const updated = this.reporter.progress(taskId, message, 'retry');
    if (updated === undefined) {
      throw new AppError('INTERNAL_ERROR', `research task disappeared after retry: ${taskId}`);
    }
    this.ensureDispatch(taskId);
    return updated;
  }

  /** Next scheduled automatic retry time for a task, when one is pending. */
  retryDueAt(taskId: string): string | undefined {
    return this.taskStore.getTask(taskId)?.nextAttemptAt;
  }

  status(taskId: string): ResearchTask | undefined {
    return this.taskStore.getTask(taskId);
  }

  steps(taskId: string): ResearchTaskStep[] {
    return this.taskStore.listSteps(taskId);
  }

  getTask(taskId: string): ResearchTask | undefined {
    return this.taskStore.getTask(taskId);
  }

  /**
   * Schedules a lightweight Quick Add capture request as a deterministic
   * research task. The task id is the request's `quickId`, so replayed
   * requests address the same `task_jobs` row. Deliveries share the Quick Add
   * serialization queue so concurrent requests for the same id cannot race.
   */
  async scheduleQuickAdd(request: QuickCaptureRequest): Promise<QuickCollectOutcome> {
    return this.serializeQuickIngest(() => this.scheduleQuickAddSerialized(request));
  }

  private async scheduleQuickAddSerialized(
    request: QuickCaptureRequest,
  ): Promise<QuickCollectOutcome> {
    const taskId = request.quickId;
    const existing = this.taskStore.getTask(taskId);

    if (existing !== undefined) {
      if (existing.status === 'completed' || existing.status === 'partial') {
        return { status: 'already_completed', taskId };
      }
      if (existing.status === 'failed' || existing.status === 'cancelled') {
        return {
          status: 'rejected',
          taskId,
          message: this.quickRejectionMessage(taskId, existing.status),
        };
      }
      this.requireCollectionTransport();
      this.ensureQuickSteps(taskId, request.platform);
      await this.start(taskId);
      return { status: 'accepted', taskId };
    }

    this.requireCollectionTransport();
    this.createScheduledQuickTask(request);
    await this.start(taskId);
    return { status: 'accepted', taskId };
  }

  private requireCollectionTransport(): CollectionTransport {
    if (this.transport === undefined) {
      throw new AppError(
        'NOT_IMPLEMENTED',
        'Collection transport is not configured; connect the browser extension channel',
      );
    }
    return this.transport;
  }

  private createScheduledQuickTask(request: QuickCaptureRequest): void {
    const taskId = request.quickId;
    const createdAt = this.timestamp();
    const name = request.title ?? request.url;
    const platforms = [request.platform];
    const task = this.taskStore.createTaskWithSteps(
      {
        id: taskId,
        name,
        status: 'pending',
        input: {
          goal: name,
          platforms,
          mode: 'link',
          url: request.url,
        },
        platforms,
        progress: 0,
        createdAt,
      },
      [
        {
          id: this.createId(),
          taskId,
          name: `${COLLECT_STEP_PREFIX}${request.platform}`,
          createdAt,
        },
        { id: this.createId(), taskId, name: NORMALIZE_STEP, createdAt },
        { id: this.createId(), taskId, name: PERSIST_STEP, createdAt },
      ],
    );
    this.reporter.append(taskId, {
      at: createdAt,
      level: 'info',
      type: 'created',
      message: 'Task created',
      stage: 'created',
      data: { platforms },
    });
    this.emitTaskUpdated(task);
  }

  /**
   * Turns a Quick Add delivery into a deterministic research task.
   *
   * The research task id is the payload's `quickId`, so a replayed delivery
   * addresses the same rows. Deliveries are serialized through their own queue
   * (not `ingestionQueue`, which `handleResult` uses) so concurrent quick adds
   * for the same id cannot race task creation or double-ingest the chunk.
   */
  async ingestQuickCollect(payload: QuickCollectPayload): Promise<QuickCollectOutcome> {
    const consistency = validateQuickCollectConsistency(payload);
    if (!consistency.ok) {
      return { status: 'rejected', taskId: payload.quickId, message: consistency.message };
    }

    return this.serializeQuickIngest(() => this.ingestQuickCollectSerialized(payload));
  }

  private async ingestQuickCollectSerialized(
    payload: QuickCollectPayload,
  ): Promise<QuickCollectOutcome> {
    const taskId = payload.quickId;
    const existing = this.taskStore.getTask(taskId);

    if (existing !== undefined) {
      if (existing.status === 'completed' || existing.status === 'partial') {
        return { status: 'already_completed', taskId };
      }
      if (existing.status === 'failed' || existing.status === 'cancelled') {
        return {
          status: 'rejected',
          taskId,
          message: this.quickRejectionMessage(taskId, existing.status),
        };
      }
      if (existing.status !== 'running') {
        const promoted = this.updateTask(taskId, {
          status: 'running',
          startedAt: existing.startedAt ?? this.timestamp(),
        });
        this.emitTaskUpdated(promoted);
      }
      this.ensureQuickSteps(taskId, payload.platform);
    } else {
      this.createQuickTask(payload);
    }

    const extensionTask = extensionTaskId(taskId, payload.platform);
    await this.handleResult({
      taskId: extensionTask,
      platform: payload.platform,
      pageUrl: payload.pageUrl,
      records: payload.records,
      extractedAt: payload.extractedAt,
      warnings: payload.warnings,
      pageIndex: 0,
      chunkIndex: 0,
    });
    this.handleCompleted(extensionTask);

    return { status: 'accepted', taskId };
  }

  /**
   * Creates (or resumes) the research task backing one user-assisted session.
   *
   * The extension session id is the research task id, so a replayed batch or a
   * desktop restart addresses the same rows. Sessions are driven by the user
   * browsing, never by TaskDispatcher, so no dispatch is scheduled here.
   */
  ensureSessionTask(payload: SessionCollectPayload): ResearchTask {
    const taskId = payload.sessionId;
    const existing = this.taskStore.getTask(taskId);
    if (existing !== undefined) {
      // A batch proves the browser session is alive, so a session left paused
      // by an older build or a manual action can safely resume.
      if (
        existing.status === 'pending' ||
        existing.status === 'waiting_for_browser' ||
        existing.status === 'paused'
      ) {
        const promoted = this.updateTask(taskId, {
          status: 'running',
          startedAt: existing.startedAt ?? this.timestamp(),
        });
        this.emitTaskUpdated(promoted);
      }
      return this.taskStore.getTask(taskId) ?? existing;
    }

    const createdAt = this.timestamp();
    const name = payload.query === undefined ? '手动采集' : `手动采集: ${payload.query}`;
    const task = this.taskStore.createTaskWithSteps(
      {
        id: taskId,
        name,
        status: 'running',
        input: { goal: payload.query ?? name, platforms: [payload.platform] },
        platforms: [payload.platform],
        progress: 0,
        startedAt: createdAt,
        createdAt,
      },
      [
        {
          id: this.createId(),
          taskId,
          name: `${COLLECT_STEP_PREFIX}${payload.platform}`,
          createdAt,
        },
        { id: this.createId(), taskId, name: NORMALIZE_STEP, createdAt },
        { id: this.createId(), taskId, name: PERSIST_STEP, createdAt },
      ],
    );
    const created = this.taskStore.getTask(taskId) ?? task;
    this.emitTaskUpdated(created);
    return created;
  }

  /**
   * Ingests one batch from a user-assisted session.
   *
   * Reuses `handleResult` (raw chunk + `runDataPipeline`) under the
   * platform-scoped extension id, so the session path has no separate SQLite
   * writer. Replaying the same `(sessionId, batchIndex)` is a no-op through
   * the existing chunk unique index. An empty batch is only a done marker.
   */
  async ingestSessionBatch(payload: SessionCollectPayload): Promise<SessionIngestOutcome> {
    const task = this.ensureSessionTask(payload);
    if (!task.platforms.includes(payload.platform)) {
      // A session task owns exactly one platform step; accepting another
      // platform would write an id the task cannot finalize.
      throw new CollectionServiceError(
        'INVALID_PAYLOAD',
        `session ${payload.sessionId} belongs to ${task.platforms.join(', ')}, received ${payload.platform}`,
      );
    }

    if (payload.records.length > 0) {
      await this.handleResult({
        taskId: extensionTaskId(payload.sessionId, payload.platform),
        platform: payload.platform,
        pageUrl: payload.pageUrl,
        records: payload.records,
        extractedAt: payload.extractedAt,
        pageIndex: payload.batchIndex,
        chunkIndex: 0,
        warnings: payload.warnings,
        ...(payload.authState === undefined ? {} : { authState: payload.authState }),
      });
    }

    if (payload.done) {
      this.handleSessionDone(payload.sessionId, payload.platform);
    }

    return { status: 'accepted' };
  }

  /** Marks the session's collection step complete through the normal flow. */
  handleSessionDone(sessionId: string, platform: string): void {
    this.handleCompleted(extensionTaskId(sessionId, platform));
  }

  private serializeQuickIngest<T>(work: () => Promise<T>): Promise<T> {
    const run = this.quickIngestQueue.then(work, work);
    this.quickIngestQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private createQuickTask(payload: QuickCollectPayload): void {
    const taskId = payload.quickId;
    const createdAt = this.timestamp();
    const name = payload.title ?? payload.url;
    this.taskStore.createTaskWithSteps(
      {
        id: taskId,
        name,
        status: 'running',
        input: { goal: name, platforms: [payload.platform] },
        platforms: [payload.platform],
        progress: 0,
        startedAt: createdAt,
        createdAt,
      },
      [
        {
          id: this.createId(),
          taskId,
          name: `${COLLECT_STEP_PREFIX}${payload.platform}`,
          createdAt,
        },
        { id: this.createId(), taskId, name: NORMALIZE_STEP, createdAt },
        { id: this.createId(), taskId, name: PERSIST_STEP, createdAt },
      ],
    );
    const created = this.taskStore.getTask(taskId);
    if (created !== undefined) {
      this.emitTaskUpdated(created);
    }
  }

  private ensureQuickSteps(taskId: string, platform: string): void {
    const existing = new Set(this.taskStore.listSteps(taskId).map((step) => step.name));
    const required = [`${COLLECT_STEP_PREFIX}${platform}`, NORMALIZE_STEP, PERSIST_STEP];
    for (const name of required) {
      if (!existing.has(name)) {
        this.taskStore.createStep({ id: this.createId(), taskId, name });
      }
    }
  }

  private quickRejectionMessage(taskId: string, status: TaskStatus): string {
    const error = this.taskStore.listSteps(taskId).find((step) => step.error !== undefined)?.error;
    return error ?? `quick add task is ${status}`;
  }

  /**
   * Persists one extension result chunk and normalizes it through the data
   * pipeline. The `(taskId, pageIndex, chunkIndex)` unique index makes replays
   * no-ops across process restarts.
   */
  async handleResult(payload: CollectResultPayload): Promise<void> {
    const parsed = CollectResultPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new CollectionServiceError(
        'INVALID_PAYLOAD',
        `invalid collect result payload: ${parsed.error.message}`,
      );
    }

    const result = parsed.data;
    const pageIndex = result.pageIndex ?? 0;
    const chunkIndex = result.chunkIndex ?? 0;
    const extensionTask = result.taskId;
    const chunkKey = `${extensionTask}:${pageIndex}:${chunkIndex}`;

    if (this.chunks.isProcessed(extensionTask, pageIndex, chunkIndex)) {
      return;
    }

    const pending = this.inFlightChunks.get(chunkKey);
    if (pending !== undefined) {
      await pending;
      return;
    }

    // A single writer keeps the manual SQLite transaction below from being
    // interleaved by another chunk's pipeline.
    const run = this.enqueueIngestion(() => this.ingestResult(result));
    this.inFlightChunks.set(chunkKey, run);
    try {
      await run;
    } catch (error) {
      // Track per-chunk ingestion attempts even when the caller reschedules
      // through the container or a replay loop. The raw row stays unprocessed.
      try {
        const message = error instanceof Error ? error.message : String(error);
        this.chunks.recordFailure(
          extensionTask,
          pageIndex,
          chunkIndex,
          redactTaskMessage(message) || 'Chunk ingestion failed',
        );
      } catch {
        // Failure bookkeeping must never hide the original ingestion error.
      }
      throw error;
    } finally {
      this.inFlightChunks.delete(chunkKey);
    }
  }

  private enqueueIngestion<T>(work: () => Promise<T>): Promise<T> {
    const run = this.ingestionQueue.then(work, work);
    this.ingestionQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async ingestResult(result: CollectResultPayload): Promise<void> {
    const pageIndex = result.pageIndex ?? 0;
    const chunkIndex = result.chunkIndex ?? 0;
    const extensionTask = result.taskId;
    const researchTaskId = researchTaskIdOf(extensionTask);

    const saved = this.chunks.save({
      id: newId(),
      taskId: extensionTask,
      pageIndex,
      chunkIndex,
      payload: result,
    });

    if (saved.record.processedAt !== undefined) {
      return;
    }

    const taskBefore = this.taskStore.getTask(researchTaskId);
    const taskMarketId = taskBefore?.input.marketId;
    // A user-assisted session can finish (done marker) before every retried
    // batch was acknowledged. Those late chunks were accepted for replay, so
    // they must still reach the pipeline; the raw-chunk unique index keeps a
    // true duplicate a no-op. The task itself stays terminal and is never
    // reopened or re-progressed.
    const lateSessionChunk =
      taskBefore !== undefined &&
      TERMINAL_STATUSES.has(taskBefore.status) &&
      isSessionTaskId(researchTaskId);
    if (taskBefore !== undefined && TERMINAL_STATUSES.has(taskBefore.status) && !lateSessionChunk) {
      // Keep the raw payload for audit, but never merge results from a
      // cancelled/failed/completed task into marketplace tables. Reviews must
      // not be silently marked processed: report the terminal-task conflict.
      if (result.action === 'reviews') {
        throw new CollectionServiceError(
          'TASK_TERMINAL',
          `cannot ingest reviews for ${taskBefore.status} task ${researchTaskId}`,
        );
      }
      this.chunks.markProcessed(extensionTask, pageIndex, chunkIndex, this.timestamp());
      return;
    }

    // Review chunks are produced by `extractReviews`, not by a listing
    // adapter. Mapping them as listings would create fake products, so they
    // take the pipeline's review path and join an earlier listing by external id.
    const isReviewChunk = result.action === 'reviews';
    // Seller-detail chunks are produced by `extractSellerDetail`. They are
    // seller rows, never products: the shop URL/name must not become a listing.
    const isSellerChunk = result.action === 'seller_detail';
    const sellerWarnings: string[] = [];
    const sellersOrUndefined = isSellerChunk
      ? result.records.flatMap((record, index) => {
          const mapped = toSellerDetail(record, result);
          if (mapped.detail === undefined) {
            sellerWarnings.push(
              `seller record ${index} skipped: ${mapped.warning ?? 'invalid seller detail'}`,
            );
            return [];
          }
          return [mapped.detail];
        })
      : undefined;

    const items =
      isReviewChunk || isSellerChunk
        ? []
        : result.records
            .map((record) => toAdapterListing(record, result))
            .filter((listing): listing is AdapterListing => listing !== undefined);
    const reviews = isReviewChunk
      ? result.records.map((record, index) => toRawReview(record, index))
      : undefined;

    if (reviews !== undefined) {
      const missingListingIds = this.missingReviewListings(result.platform, reviews);
      if (missingListingIds.length > 0) {
        throw new AppError(
          'INVALID_DATA',
          `cannot ingest reviews before their listings exist: ${missingListingIds.join(', ')}`,
          {
            retryable: true,
            context: {
              taskId: extensionTask,
              platform: result.platform,
              missingListingIds,
            },
          },
        );
      }
    }

    const searchContext: SearchIngestContext | undefined =
      taskBefore !== undefined &&
      (taskBefore.input.mode ?? 'search') === 'search' &&
      !researchTaskId.startsWith('quick:') &&
      !isSessionTaskId(researchTaskId)
        ? {
            term: taskBefore.input.goal,
            taskId: researchTaskId,
            pageIndex,
            ...(taskBefore.input.marketId === undefined
              ? {}
              : { marketId: taskBefore.input.marketId }),
          }
        : undefined;

    const pipelineResult = await this.ingestInTransaction(
      result,
      items,
      reviews,
      sellersOrUndefined,
      taskMarketId,
      searchContext,
    );

    if (lateSessionChunk) {
      // Persisted, but a completed/failed/cancelled session keeps its terminal
      // status and progress; only the data is appended.
      this.notifyReviewsIngested(result, pipelineResult.reviews, researchTaskId);
      return;
    }

    // Review analysis is a low-priority background task. Notify after the
    // ingest transaction committed and never wait for extraction to finish.
    this.notifyReviewsIngested(result, pipelineResult.reviews, researchTaskId);

    const task = this.ensureRunning(researchTaskId);
    if (task === undefined) {
      return;
    }

    // A search task captures products under a keyword; link and review tasks
    // do not. The callback runs after the ingest transaction committed, and a
    // listener failure must not corrupt the task's progress.
    if (
      (task.input.mode ?? 'search') === 'search' &&
      pipelineResult.listings.length > 0 &&
      this.onListingsIngested !== undefined
    ) {
      try {
        this.onListingsIngested({
          taskId: researchTaskId,
          platform: result.platform,
          term: task.input.goal,
          ...(task.input.marketId === undefined ? {} : { marketId: task.input.marketId }),
          listingExternalIds: pipelineResult.listings.map((listing) => listing.externalId),
        });
      } catch (error) {
        console.error('[collection] failed to link collected listings', error);
      }
    }

    const collected = isSellerChunk
      ? pipelineResult.counts.sellers
      : isReviewChunk
        ? (reviews?.length ?? 0)
        : items.length;
    const warnings = isSellerChunk ? [...sellerWarnings, ...pipelineResult.warnings] : [];
    const progress = this.progressFor(task, result);
    const message = collectedMessage(result.action, collected, warnings);
    const updated = this.updateTask(researchTaskId, { progress });
    this.reporter.append(researchTaskId, {
      level: 'info',
      type: 'page_committed',
      message,
      stage: result.platform,
      pageIndex,
      url: result.pageUrl,
      data: {
        platform: result.platform,
        chunkIndex,
        records: collected,
      },
    });
    this.emitTaskUpdated(updated);
    this.emitProgress(researchTaskId, progress, message);
  }

  private notifyReviewsIngested(
    result: CollectResultPayload,
    reviews: readonly { id: string; listingId: string }[],
    researchTaskId: string,
  ): void {
    if (reviews.length === 0 || this.onReviewsIngested === undefined) {
      return;
    }
    try {
      this.onReviewsIngested({
        taskId: researchTaskId,
        platform: result.platform,
        reviewIds: reviews.map((review) => review.id),
        listingIds: [...new Set(reviews.map((review) => review.listingId))],
      });
    } catch (error) {
      console.error('[collection] failed to enqueue review analysis', error);
    }
  }

  /**
   * Returns the review listing external ids that are not stored for `platform`.
   *
   * Reviews join an existing listing by external id. If a review chunk arrives
   * before its listing, the caller throws a retryable error and leaves the raw
   * chunk unprocessed so a replay can persist the reviews later.
   */
  private missingReviewListings(platform: string, reviews: PipelineRawReview[]): string[] {
    const listingIds = [...new Set(reviews.map((review) => review.listingExternalId))];
    if (listingIds.length === 0) {
      return [];
    }

    const statement = this.database.sqlite.prepare(
      'SELECT 1 AS found FROM platform_listings WHERE platform_id = ? AND external_id = ? LIMIT 1',
    );
    return listingIds.filter((listingId) => statement.get(platform, listingId) === undefined);
  }

  /**
   * Runs the pipeline and marks the chunk processed in one SQLite transaction.
   *
   * The default data pipeline is asynchronous for its public shape but performs
   * no awaits internally; the ingestion queue serializes chunks so the manual
   * transaction cannot be interleaved by another writer. A failure rolls back
   * every listing/observation/evidence/review row and leaves the raw chunk
   * unprocessed, so a retry starts from a clean slate.
   */
  private async ingestInTransaction(
    result: CollectResultPayload,
    items: AdapterListing[],
    reviews?: PipelineRawReview[],
    sellers?: PipelineSellerDetail[],
    marketId?: string,
    searchContext?: SearchIngestContext,
  ): Promise<PipelineResult> {
    const pageIndex = result.pageIndex ?? 0;
    const chunkIndex = result.chunkIndex ?? 0;
    const extensionTask = result.taskId;
    const sqlite = this.database.sqlite;

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const pipelineResult = await this.runPipeline(
        {
          items,
          ...(reviews === undefined ? {} : { reviews }),
          ...(sellers === undefined ? {} : { sellers }),
          chunkId: `${extensionTask}:${pageIndex}:${chunkIndex}`,
          sourceId: result.platform,
          collectedAt: result.extractedAt,
        },
        this.pipelineDependencies(result.platform, result.extractedAt, marketId),
      );
      this.recordKeywordSnapshot(result, pipelineResult, searchContext);
      this.chunks.markProcessed(extensionTask, pageIndex, chunkIndex, this.timestamp());
      sqlite.exec('COMMIT');
      return pipelineResult;
    } catch (error) {
      if (sqlite.inTransaction) {
        sqlite.exec('ROLLBACK');
      }
      throw error;
    }
  }

  /**
   * Persist a search-results snapshot for normalized listings that carry a
   * position. Results without a position are not invented as ranks.
   */
  private recordKeywordSnapshot(
    result: CollectResultPayload,
    pipelineResult: PipelineResult,
    searchContext: SearchIngestContext | undefined,
  ): void {
    if (searchContext === undefined || this.keywordSnapshots === undefined) {
      return;
    }

    const results = pipelineResult.listings.flatMap((listing) => {
      if (listing.searchPosition === undefined) {
        return [];
      }
      return [
        {
          externalId: listing.externalId,
          position: listing.searchPosition,
          resultType: listing.searchResultType ?? 'unknown',
          title: listing.title,
          url: listing.url,
          ...(listing.price === undefined
            ? {}
            : { price: listing.price.amount, currency: listing.price.currency }),
          ...(listing.rating === undefined ? {} : { rating: listing.rating }),
          ...(listing.reviewCount === undefined ? {} : { reviewCount: listing.reviewCount }),
        },
      ];
    });

    if (results.length === 0) {
      return;
    }

    this.keywordSnapshots.recordSearchSnapshot({
      term: searchContext.term,
      ...(searchContext.marketId === undefined ? {} : { marketId: searchContext.marketId }),
      platform: result.platform,
      queryText: searchContext.term,
      observedAt: result.extractedAt,
      sourceUrl: result.pageUrl,
      sourceTaskId: searchContext.taskId,
      pageIndex: searchContext.pageIndex,
      results,
    });
  }

  /** Handles a `task.completed` event from the extension. */
  handleCompleted(extensionTask: string): void {
    const researchTaskId = researchTaskIdOf(extensionTask);
    const platform = platformOfExtensionTask(extensionTask) ?? 'unknown';
    const existingTask = this.taskStore.getTask(researchTaskId);
    if (existingTask === undefined || TERMINAL_STATUSES.has(existingTask.status)) {
      return;
    }

    const step = this.taskStore
      .listSteps(researchTaskId)
      .find((candidate) => candidate.name === `${COLLECT_STEP_PREFIX}${platform}`);
    if (step === undefined) {
      return;
    }
    if (!TERMINAL_STATUSES.has(step.status)) {
      // Never complete an extension-driven task over an unprocessed chunk or
      // while an ingestion replay is pending: remember the completion signal
      // and settle it after replay. User-assisted sessions intentionally keep
      // accepting late retried batches after their done marker.
      const pendingIngestion =
        !isSessionTaskId(researchTaskId) &&
        (this.hasUnprocessedChunks(extensionTask) ||
          this.isIngestionStep(step) ||
          (existingTask.status === 'retry_scheduled' &&
            this.isIngestionFailure(existingTask.lastFailure) &&
            step.status === 'retry_scheduled'));
      if (pendingIngestion) {
        this.deferredCompletions.add(extensionTask);
        return;
      }
    }

    const task = this.ensureRunning(researchTaskId);
    if (task === undefined || task.status === 'paused') {
      return;
    }
    if (!TERMINAL_STATUSES.has(step.status)) {
      this.markStepRunning(step);
      this.transitionStep(step.id, 'completed', { completedAt: this.timestamp() });
      this.clearStepFailureFields(step.id);
    }

    this.reconcileTaskOutcome(researchTaskId);
  }

  /**
   * Handles a structured `task.failed` event (or a dispatch rejection) for one
   * platform-scoped extension task. The retry policy decides between blocked,
   * scheduled auto-retry and terminal failure; sibling platforms are untouched.
   */
  handleFailure(extensionTask: string, failure: CollectionFailure): void {
    const researchTaskId = researchTaskIdOf(extensionTask);
    const platform = platformOfExtensionTask(extensionTask) ?? 'unknown';
    const existing = this.taskStore.getTask(researchTaskId);
    if (
      existing === undefined ||
      TERMINAL_STATUSES.has(existing.status) ||
      existing.status === 'paused'
    ) {
      return;
    }

    const step = this.taskStore
      .listSteps(researchTaskId)
      .find((candidate) => candidate.name === `${COLLECT_STEP_PREFIX}${platform}`);
    const incomingAttempt =
      Number.isFinite(failure.attempt) && failure.attempt > 0 ? Math.floor(failure.attempt) : 1;

    // Extension retries can replay the same task.failed event. A platform step
    // already parked in retry_scheduled/blocked/waiting with the same failure
    // code and attempt must be ignored so a duplicate cannot inflate the
    // attempt count or exhaust retries.
    if (
      step !== undefined &&
      (step.status === 'retry_scheduled' ||
        step.status === 'blocked' ||
        step.status === 'waiting_for_browser') &&
      step.failure !== undefined &&
      step.failure.code === failure.code &&
      incomingAttempt <= Math.max(1, Math.floor(step.failure.attempt))
    ) {
      return;
    }

    if (
      failure.code === 'BROWSER_DISCONNECTED' &&
      step !== undefined &&
      this.isIngestionStep(step) &&
      !TERMINAL_STATUSES.has(step.status)
    ) {
      // An ingestion replay owns the step while chunks are still unprocessed;
      // a gateway disconnect must not replace its diagnostics or timers.
      return;
    }

    if (failure.code === 'BROWSER_DISCONNECTED') {
      this.handleBrowserDisconnected(researchTaskId, platform, step, existing, failure);
      return;
    }

    const task = this.ensureRunning(researchTaskId);
    if (task === undefined || task.status === 'paused') {
      return;
    }

    const attempt = Math.max(incomingAttempt, (task.attemptCount ?? 0) + 1);
    const effective = sanitizeCollectionFailure({
      ...failure,
      stage: failure.stage.length > 0 ? failure.stage : 'collection',
      attempt,
      ...(failure.platform === undefined && platform !== 'unknown' ? { platform } : {}),
    });
    const decision = decideTaskRetry(effective, { now: this.now() });

    if (step === undefined) {
      this.applyWholeTaskFailure(researchTaskId, effective, decision);
      return;
    }
    if (TERMINAL_STATUSES.has(step.status)) {
      return;
    }

    const target: TaskStatus =
      decision.action === 'blocked'
        ? 'blocked'
        : decision.action === 'retry'
          ? 'retry_scheduled'
          : 'failed';
    this.transitionStep(step.id, target, {
      error: effective.message,
      errorCode: effective.code,
      failure: effective,
      ...(target === 'failed' ? { completedAt: this.timestamp() } : {}),
    });

    this.reconcileTaskOutcome(researchTaskId, {
      failure: effective,
      decision,
      ...(decision.action === 'retry' ? { nextAttemptAt: decision.nextAttemptAt } : {}),
    });
  }

  /**
   * A browser/extension disconnect parks the platform step in
   * `waiting_for_browser` without consuming attempt budget. The reconnect hook
   * (`retryWaitingTasks`) re-dispatches the same extension task idempotently.
   */
  private handleBrowserDisconnected(
    researchTaskId: string,
    platform: string,
    step: ResearchTaskStep | undefined,
    existing: ResearchTask,
    failure: CollectionFailure,
  ): void {
    let task = existing;
    if (
      task.status === 'pending' ||
      task.status === 'blocked' ||
      task.status === 'retry_scheduled'
    ) {
      task = this.ensureRunning(researchTaskId) ?? task;
    }
    if (TERMINAL_STATUSES.has(task.status) || task.status === 'paused') {
      return;
    }
    if (step !== undefined && TERMINAL_STATUSES.has(step.status)) {
      return;
    }

    // Disconnects are expected when the extension is closed or has not
    // connected yet; never let repeated disconnects exhaust retry attempts.
    const preservedAttempt = Math.max(1, task.attemptCount ?? 0, step?.failure?.attempt ?? 0);
    const effective = sanitizeCollectionFailure({
      ...failure,
      code: 'BROWSER_DISCONNECTED',
      kind: 'transient',
      retryable: true,
      stage: failure.stage.length > 0 ? failure.stage : 'dispatch',
      attempt: preservedAttempt,
      ...(failure.platform === undefined && platform !== 'unknown' ? { platform } : {}),
    });

    if (step !== undefined) {
      this.transitionStep(step.id, 'waiting_for_browser', {
        error: effective.message,
        errorCode: effective.code,
        failure: effective,
      });
    }

    this.clearRetryTimer(researchTaskId);
    const at = this.timestamp();
    const updated = this.updateTask(researchTaskId, {
      ...(task.status === 'waiting_for_browser'
        ? {}
        : { status: 'waiting_for_browser' as TaskStatus }),
      lastFailure: effective,
      lastStage: effective.stage,
      lastProgressMessage: effective.message,
      lastActivityAt: at,
      nextAttemptAt: null,
    });
    this.reporter.append(researchTaskId, {
      at,
      level: 'warning',
      type: 'progress',
      code: effective.code,
      message: effective.message,
      stage: effective.stage,
      data: { failure: effective as unknown as JsonObject, waitingForBrowser: true },
    });
    this.emitTaskUpdated(updated);
    this.emitProgress(researchTaskId, updated.progress, effective.message);
  }

  /**
   * Legacy adapter for older callers that only send a string error and an
   * optional error code. Normalizes into the shared failure contract.
   */
  handleFailed(extensionTask: string, error: string, errorCode?: string): void {
    const platform = platformOfExtensionTask(extensionTask);
    const failure = toCollectionFailure(new Error(error), {
      code: errorCode ?? 'INTERNAL_ERROR',
      message: error,
      stage: 'collection',
      ...(platform === undefined ? {} : { platform }),
    });
    this.handleFailure(extensionTask, failure);
  }

  /**
   * Coordinates a desktop ingestion failure for one extension task: stops the
   * extension at its checkpoint, records INGESTION_FAILED on the platform step
   * and task timeline, and schedules a bounded replay of the raw chunk.
   * Exhausted attempts mark the platform step and task failed with diagnostics.
   */
  async handleIngestionFailure(extensionTask: string, error: unknown): Promise<void> {
    const researchTaskId = researchTaskIdOf(extensionTask);
    const platform = platformOfExtensionTask(extensionTask) ?? 'unknown';
    const rawMessage =
      error instanceof Error ? error.message : typeof error === 'string' ? error : String(error);
    const message = rawMessage.length > 0 ? rawMessage : 'Collection chunk ingestion failed';

    // Stop the extension for this task even when the local task is already
    // terminal or paused; otherwise it could keep collecting into a dead task.
    await this.sendPauseForExtensionTask(extensionTask, researchTaskId);

    const task = this.taskStore.getTask(researchTaskId);
    if (task === undefined) {
      return;
    }
    if (TERMINAL_STATUSES.has(task.status) || task.status === 'paused') {
      this.reporter.append(researchTaskId, {
        level: 'warning',
        type: 'ingestion_failed',
        code: INGESTION_FAILURE_CODE,
        message: `INGESTION_FAILED: ${message}`,
        stage: 'ingestion',
        data: { platform, extensionTask },
      });
      // The timeline gained an event even though the task status is unchanged;
      // notify listeners so an open task drawer refreshes.
      this.emitTaskUpdated(task);
      return;
    }

    const step = this.taskStore
      .listSteps(researchTaskId)
      .find((candidate) => candidate.name === `${COLLECT_STEP_PREFIX}${platform}`);
    const chunkAttempt = this.maxUnprocessedChunkAttempt(extensionTask);
    const previousAttempt = Math.max(
      step?.failure?.attempt ?? 0,
      task.lastFailure?.attempt ?? 0,
      task.attemptCount ?? 0,
    );
    const attempt =
      chunkAttempt > previousAttempt
        ? Math.max(1, chunkAttempt, previousAttempt)
        : Math.max(1, chunkAttempt, previousAttempt) + 1;
    const failure = sanitizeCollectionFailure({
      code: INGESTION_FAILURE_CODE,
      kind: 'ingestion',
      message: `INGESTION_FAILED: ${message}`,
      stage: 'ingestion',
      retryable: true,
      attempt,
      ...(platform === 'unknown' ? {} : { platform }),
      context: { extensionTask, platform },
    });
    const decision = decideTaskRetry(failure, {
      now: this.now(),
      maxAttempts: MAX_INGESTION_ATTEMPTS,
    });
    const willRetry = decision.action === 'retry';
    const nextAttemptAt = decision.action === 'retry' ? decision.nextAttemptAt : undefined;

    this.reporter.append(researchTaskId, {
      at: this.timestamp(),
      level: willRetry ? 'warning' : 'error',
      type: 'ingestion_failed',
      code: failure.code,
      message: failure.message,
      stage: failure.stage,
      data: {
        failure: failure as unknown as JsonObject,
        platform,
        extensionTask,
        attempt,
        maxAttempts: MAX_INGESTION_ATTEMPTS,
        replayed: false,
        ...(nextAttemptAt === undefined ? {} : { nextAttemptAt }),
      },
    });

    if (step === undefined || TERMINAL_STATUSES.has(step.status)) {
      if (step === undefined) {
        if (decision.action === 'retry') {
          this.reporter.markRetryScheduled(researchTaskId, failure, decision.nextAttemptAt);
          this.clearRetryTimer(researchTaskId);
          this.scheduleIngestionRetry(extensionTask, decision.nextAttemptAt);
        } else if (decision.action === 'blocked') {
          this.reporter.markBlocked(researchTaskId, failure);
        } else {
          this.reporter.markFailed(researchTaskId, failure);
        }
      } else if (willRetry) {
        this.scheduleIngestionRetry(extensionTask, decision.nextAttemptAt);
      }
      return;
    }

    if (decision.action === 'retry') {
      this.transitionStep(step.id, 'retry_scheduled', {
        error: failure.message,
        errorCode: failure.code,
        failure,
      });
      // The ingestion retry is a local chunk replay, not a fresh collect.task
      // dispatch, so suppress the task-level requeue timer and schedule the
      // replay timer instead.
      this.clearRetryTimer(researchTaskId);
      this.reconcileTaskOutcome(researchTaskId, {
        failure,
        decision,
        nextAttemptAt: decision.nextAttemptAt,
        scheduleTimer: false,
      });
      this.clearRetryTimer(researchTaskId);
      this.scheduleIngestionRetry(extensionTask, decision.nextAttemptAt);
      return;
    }

    if (decision.action === 'blocked') {
      this.transitionStep(step.id, 'blocked', {
        error: failure.message,
        errorCode: failure.code,
        failure,
      });
      this.clearIngestionTimer(extensionTask);
      this.clearRetryTimer(researchTaskId);
      this.reconcileTaskOutcome(researchTaskId, { failure, decision, scheduleTimer: false });
      return;
    }

    this.transitionStep(step.id, 'failed', {
      error: failure.message,
      errorCode: failure.code,
      failure,
      completedAt: this.timestamp(),
    });
    this.clearIngestionTimer(extensionTask);
    this.clearRetryTimer(researchTaskId);
    this.deferredCompletions.delete(extensionTask);
    this.reconcileTaskOutcome(researchTaskId, { failure, decision, scheduleTimer: false });
  }

  /**
   * Replays raw chunks left unprocessed by a previous ingestion failure or a
   * crashed process. Each row goes through the same idempotent `handleResult`
   * path; failures increment the chunk attempt counter and reschedule with the
   * shared retry policy until attempts are exhausted.
   */
  async replayUnprocessedChunks(limit = 100): Promise<void> {
    // Coalesce concurrent triggers (timers, startup scan, manual replay) so one
    // unprocessed chunk is attempted once per replay pass: two callers must not
    // both record a failure or append duplicate ingestion_failed events.
    if (this.replayInFlight !== undefined) {
      return this.replayInFlight;
    }
    const run = this.replayUnprocessedChunksSerialized(limit);
    this.replayInFlight = run;
    const clear = (): void => {
      if (this.replayInFlight === run) {
        this.replayInFlight = undefined;
      }
    };
    void run.then(clear, clear);
    return run;
  }

  private async replayUnprocessedChunksSerialized(limit: number): Promise<void> {
    const rows = this.chunks.listUnprocessed(limit);
    for (const row of rows) {
      const researchTaskId = researchTaskIdOf(row.taskId);
      const task = this.taskStore.getTask(researchTaskId);
      if (
        task !== undefined &&
        TERMINAL_STATUSES.has(task.status) &&
        !isSessionTaskId(researchTaskId)
      ) {
        continue;
      }

      if (row.attemptCount >= MAX_INGESTION_ATTEMPTS) {
        await this.handleIngestionFailure(
          row.taskId,
          new Error(row.lastError ?? 'Collection chunk ingestion failed'),
        );
        continue;
      }

      const parsed = CollectResultPayloadSchema.safeParse(row.payload);
      if (!parsed.success) {
        const message = `INGESTION_FAILED: invalid stored chunk payload: ${parsed.error.message}`;
        try {
          this.chunks.recordFailure(
            row.taskId,
            row.pageIndex,
            row.chunkIndex,
            redactTaskMessage(message),
          );
        } catch {
          // Keep attempting the failure transition even if bookkeeping fails.
        }
        await this.handleIngestionFailure(row.taskId, new Error(message));
        continue;
      }

      const attemptBefore = row.attemptCount;
      try {
        await this.handleResult(parsed.data);
        this.clearIngestionTimer(row.taskId);
        await this.maybeResumeAfterIngestionRecovery(row.taskId);
      } catch (error) {
        const current = this.chunks.find(row.taskId, row.pageIndex, row.chunkIndex);
        if (
          current !== undefined &&
          current.processedAt === undefined &&
          current.attemptCount <= attemptBefore
        ) {
          try {
            const message = error instanceof Error ? error.message : String(error);
            this.chunks.recordFailure(
              row.taskId,
              row.pageIndex,
              row.chunkIndex,
              redactTaskMessage(message) || 'Chunk ingestion failed',
            );
          } catch {
            // Keep the original failure handling.
          }
        }
        await this.handleIngestionFailure(row.taskId, error);
      }
    }
  }

  /**
   * Number of raw chunks stored for one research task, including every
   * platform-scoped extension id. Used by tests and diagnostics.
   */
  getStoredResultCount(taskId: string): number {
    const row = this.database.sqlite
      .prepare(
        `SELECT COUNT(*) AS count
           FROM collection_result_chunks
          WHERE task_id = ? OR task_id LIKE ? ESCAPE '\\'`,
      )
      .get(taskId, `${escapeLike(taskId)}${EXTENSION_TASK_SEPARATOR}%`) as
      | { count: number }
      | undefined;
    return row?.count ?? 0;
  }

  private activeCollectPlatforms(taskId: string): string[] {
    return this.taskStore
      .listSteps(taskId)
      .filter(
        (step) =>
          step.name.startsWith(COLLECT_STEP_PREFIX) &&
          step.status !== 'completed' &&
          step.status !== 'cancelled',
      )
      .map((step) => step.name.slice(COLLECT_STEP_PREFIX.length));
  }

  /**
   * Best-effort propagation of a lifecycle control to the extension.
   *
   * The local intent is already persisted, so a disconnected extension client must
   * not turn a successful pause/cancel into an error. Failures surface as a
   * progress warning and are reconciled by the next task dispatch.
   */
  private async sendControls(
    taskId: string,
    action: CollectionControlAction,
    platforms?: string[],
    checkpoint?: string,
  ): Promise<void> {
    const transport = this.transport;
    const sendControl = transport?.sendControl?.bind(transport);
    if (sendControl === undefined) {
      return;
    }

    const targets = platforms ?? this.activeCollectPlatforms(taskId);
    await Promise.all(
      targets.map(async (platform) => {
        try {
          await sendControl({
            taskId: extensionTaskId(taskId, platform),
            action,
            ...(checkpoint === undefined ? {} : { checkpoint }),
          });
        } catch (error) {
          const task = this.taskStore.getTask(taskId);
          const message = error instanceof Error ? error.message : String(error);
          this.emitProgress(
            taskId,
            task?.progress ?? 0,
            `Could not deliver ${action} to ${platform}: ${message}`,
          );
        }
      }),
    );
  }

  /**
   * Dispatches every runnable platform concurrently and independently. One
   * platform rejection records its own failure and never aborts siblings.
   */
  private async dispatch(taskId: string): Promise<void> {
    const transport = this.transport;
    if (transport === undefined) {
      return;
    }

    try {
      const initial = this.taskStore.getTask(taskId);
      if (
        initial === undefined ||
        TERMINAL_STATUSES.has(initial.status) ||
        initial.status === 'paused' ||
        initial.status === 'blocked' ||
        initial.status === 'retry_scheduled'
      ) {
        return;
      }

      const runnable = this.taskStore
        .listSteps(taskId)
        .filter(
          (step) =>
            step.name.startsWith(COLLECT_STEP_PREFIX) &&
            (step.status === 'pending' || step.status === 'waiting_for_browser'),
        );
      if (runnable.length === 0) {
        return;
      }

      await Promise.allSettled(
        runnable.map((step) => this.dispatchStep(taskId, step.id, transport)),
      );
    } catch (error) {
      // Dispatch errors are task failures, not worker crashes.
      try {
        const task = this.taskStore.getTask(taskId);
        if (task !== undefined && !TERMINAL_STATUSES.has(task.status) && task.status !== 'paused') {
          const attempt = (task.attemptCount ?? 0) + 1;
          const failure = sanitizeCollectionFailure(
            toCollectionFailure(error, { stage: 'dispatch', attempt }),
          );
          this.applyWholeTaskFailure(
            taskId,
            failure,
            decideTaskRetry(failure, { now: this.now() }),
          );
        }
      } catch (persistError) {
        console.error('[collection] failed to record task failure', persistError);
      }
    }
  }

  private async dispatchStep(
    taskId: string,
    stepId: string,
    transport: CollectionTransport,
  ): Promise<void> {
    const task = this.taskStore.getTask(taskId);
    if (
      task === undefined ||
      TERMINAL_STATUSES.has(task.status) ||
      task.status === 'paused' ||
      task.status === 'blocked' ||
      task.status === 'retry_scheduled'
    ) {
      return;
    }

    const current = this.taskStore.listSteps(taskId).find((candidate) => candidate.id === stepId);
    if (current === undefined || TERMINAL_STATUSES.has(current.status)) {
      return;
    }
    if (current.status !== 'pending' && current.status !== 'waiting_for_browser') {
      return;
    }

    const platform = current.name.slice(COLLECT_STEP_PREFIX.length);
    const rerun = this.rerunSteps.delete(current.id);
    const resumeMarker = rerun
      ? (this.resumeSteps.delete(current.id), false)
      : this.resumeSteps.delete(current.id);
    const deliveryMode: CollectionTaskMode = rerun
      ? 'rerun'
      : resumeMarker ||
          current.retryCount > 0 ||
          (task.attemptCount ?? 0) > 0 ||
          current.status === 'waiting_for_browser'
        ? 'resume'
        : 'start';

    this.markStepRunning(current);

    const inputMode = task.input.mode ?? 'search';
    const action: CollectAction =
      inputMode === 'reviews' ? 'reviews' : inputMode === 'link' ? 'listing_detail' : 'search';
    // Consume the marker before sending so an extension re-dispatch cannot
    // silently clear a pause the user did not acknowledge again.
    const clearAttention = this.attentionRetries.delete(current.id);
    const attemptId = this.createId();
    const request: CollectionTransportRequest = {
      taskId: extensionTaskId(taskId, platform),
      platform: platform as CollectPlatform,
      action,
      ...(inputMode === 'search' ? { query: task.input.goal } : {}),
      url:
        inputMode === 'search'
          ? searchUrlFor(platform, task.input.goal)
          : (task.input.url as string),
      ...(inputMode === 'reviews'
        ? { maxPages: REVIEW_MAX_PAGES, maxItems: REVIEW_MAX_ITEMS }
        : {}),
      mode: deliveryMode,
      attemptId,
      leaseMs: DEFAULT_LEASE_MS,
      ...(deliveryMode === 'rerun' ? { rerun: true } : {}),
      ...(clearAttention ? { clearAttention: true } : {}),
    };

    if (transport.dispatchTask !== undefined) {
      try {
        const accepted = await transport.dispatchTask(request);
        const latestTask = this.taskStore.getTask(taskId);
        if (latestTask === undefined || latestTask.status !== 'running') {
          return;
        }
        this.reporter.accepted(
          taskId,
          accepted.attemptId || attemptId,
          accepted.acceptedAt || this.timestamp(),
        );
      } catch (error) {
        this.handleDispatchError(
          taskId,
          platform,
          request.taskId ?? extensionTaskId(taskId, platform),
          error,
        );
      }
      return;
    }

    try {
      await transport.sendTask(request);
    } catch (error) {
      this.handleDispatchError(
        taskId,
        platform,
        request.taskId ?? extensionTaskId(taskId, platform),
        error,
      );
      return;
    }

    // Cancellation/failure/pause can happen while the extension is working.
    // Never complete a step based on a task that is no longer runnable.
    const latestTask = this.taskStore.getTask(taskId);
    if (latestTask === undefined || latestTask.status !== 'running') {
      return;
    }

    const latestStep = this.taskStore
      .listSteps(taskId)
      .find((candidate) => candidate.id === current.id);
    if (latestStep !== undefined && latestStep.status === 'running') {
      this.transitionStep(latestStep.id, 'completed', { completedAt: this.timestamp() });
      this.clearStepFailureFields(latestStep.id);
    }
    this.reconcileTaskOutcome(taskId);
  }

  private handleDispatchError(
    taskId: string,
    platform: string,
    extensionTask: string,
    error: unknown,
  ): void {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined || TERMINAL_STATUSES.has(task.status) || task.status === 'paused') {
      return;
    }
    const attempt = (task.attemptCount ?? 0) + 1;
    const failure = toCollectionFailure(error, {
      platform,
      stage: 'dispatch',
      attempt,
    });
    this.handleFailure(extensionTask, failure);
  }

  private applyWholeTaskFailure(
    taskId: string,
    failure: CollectionFailure,
    decision: TaskRetryDecision,
  ): void {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined || TERMINAL_STATUSES.has(task.status) || task.status === 'paused') {
      return;
    }
    this.clearRetryTimer(taskId);
    if (decision.action === 'retry') {
      this.reporter.markRetryScheduled(taskId, failure, decision.nextAttemptAt);
      this.scheduleRetryTimer(taskId, decision.nextAttemptAt);
    } else if (decision.action === 'blocked') {
      this.reporter.markBlocked(taskId, failure);
    } else {
      this.reporter.markFailed(taskId, failure);
    }
  }

  private ensureDispatch(taskId: string): void {
    if (this.inFlight.has(taskId)) {
      // A pending step may have been made runnable while the current loop was
      // awaiting an older dispatch; rerun the loop once it settles.
      this.redispatchRequested.add(taskId);
      return;
    }

    const run = (async () => {
      try {
        do {
          this.redispatchRequested.delete(taskId);
          await this.dispatch(taskId);
        } while (this.redispatchRequested.has(taskId));
      } catch (error) {
        // Dispatch already converts failures into task state; this is a last
        // resort for a closed database during shutdown.
        console.error('[collection] dispatch failed outside task persistence', error);
      } finally {
        this.inFlight.delete(taskId);
        if (this.redispatchRequested.has(taskId)) {
          this.ensureDispatch(taskId);
        }
      }
    })();
    this.inFlight.set(taskId, run);
  }

  /**
   * Recomputes the task status from its collection steps using
   * `deriveCollectionOutcome`. Pending/running siblings keep the task running;
   * blocked and retry_scheduled take precedence over partial results.
   */
  private reconcileTaskOutcome(
    taskId: string,
    context: {
      failure?: CollectionFailure;
      decision?: TaskRetryDecision;
      nextAttemptAt?: string;
      scheduleTimer?: boolean;
    } = {},
  ): void {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined || TERMINAL_STATUSES.has(task.status) || task.status === 'paused') {
      return;
    }

    const steps = this.taskStore.listSteps(taskId);
    const collectSteps = steps.filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));
    if (collectSteps.length === 0) {
      return;
    }

    const outcome = deriveCollectionOutcome(collectSteps);
    const scheduleTimer = context.scheduleTimer ?? true;

    if (outcome === 'running') {
      if (context.failure !== undefined && context.decision !== undefined) {
        const eventType =
          context.decision.action === 'blocked'
            ? 'blocked'
            : context.decision.action === 'fail'
              ? 'failed'
              : 'retry_scheduled';
        const nextAttemptAt =
          context.decision.action === 'retry' && context.nextAttemptAt !== undefined
            ? context.nextAttemptAt
            : null;
        this.reporter.noteFailure(taskId, context.failure, {
          eventType,
          nextAttemptAt,
        });
        if (nextAttemptAt !== null && scheduleTimer) {
          this.scheduleRetryTimer(taskId, nextAttemptAt);
        }
      }
      return;
    }

    if (outcome === 'blocked') {
      if (task.status === 'blocked' && context.decision?.action !== 'blocked') {
        return;
      }
      const blockedStep = collectSteps.find((step) => step.status === 'blocked');
      const failure =
        context.decision?.action === 'blocked' && context.failure !== undefined
          ? context.failure
          : (blockedStep?.failure ?? task.lastFailure ?? this.failureFromStep(blockedStep));
      this.clearRetryTimer(taskId);
      this.reporter.markBlocked(taskId, failure);
      return;
    }

    if (outcome === 'retry_scheduled') {
      const retryStep = collectSteps.find((step) => step.status === 'retry_scheduled');
      const failure =
        context.decision?.action === 'retry' && context.failure !== undefined
          ? context.failure
          : (retryStep?.failure ?? task.lastFailure ?? this.failureFromStep(retryStep));
      const nextAttemptAt =
        context.decision?.action === 'retry' && context.nextAttemptAt !== undefined
          ? context.nextAttemptAt
          : (task.nextAttemptAt ?? this.nextRetryTime(failure));
      if (task.status !== 'retry_scheduled') {
        this.reporter.markRetryScheduled(taskId, failure, nextAttemptAt);
      } else if (context.failure !== undefined && context.decision?.action === 'retry') {
        this.reporter.markRetryScheduled(taskId, failure, nextAttemptAt);
      }
      if (scheduleTimer) {
        this.scheduleRetryTimer(taskId, nextAttemptAt);
      }
      return;
    }

    if (outcome === 'failed') {
      const failedStep = collectSteps.find((step) => step.status === 'failed');
      const failure =
        context.decision?.action === 'fail' && context.failure !== undefined
          ? context.failure
          : (failedStep?.failure ?? task.lastFailure ?? this.failureFromStep(failedStep));
      this.clearRetryTimer(taskId);
      this.reporter.markFailed(taskId, failure);
      return;
    }

    if (outcome === 'completed' || outcome === 'partial') {
      this.finalizeTerminal(taskId, outcome);
      return;
    }

    // Cancelled outcome is normally handled by `cancel()`; only settle the
    // normalize/persist markers here if every platform was cancelled.
    if (outcome === 'cancelled') {
      this.clearRetryTimer(taskId);
      this.finalizeTerminal(taskId, 'partial');
    }
  }

  private failureFromStep(step: ResearchTaskStep | undefined): CollectionFailure {
    if (step?.failure !== undefined) {
      return step.failure;
    }
    return sanitizeCollectionFailure({
      code: step?.errorCode ?? 'COLLECTION_FAILED',
      kind: 'permanent',
      message: step?.error ?? 'Collection failed',
      stage: step?.name ?? 'collection',
      retryable: false,
      attempt: Math.max(1, (step?.retryCount ?? 0) + 1),
    });
  }

  private nextRetryTime(failure: CollectionFailure): string {
    const decision = decideTaskRetry(failure, { now: this.now() });
    if (decision.action === 'retry') {
      return decision.nextAttemptAt;
    }
    return new Date(this.now().getTime() + 1_000).toISOString();
  }

  private finalizeTerminal(taskId: string, outcome: 'completed' | 'partial'): void {
    const task = this.ensureRunning(taskId);
    if (task === undefined) {
      return;
    }
    if (task.status === 'paused') {
      return;
    }

    const now = this.timestamp();
    const steps = this.taskStore.listSteps(taskId);
    const collectSteps = steps.filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));
    if (collectSteps.length === 0) {
      return;
    }

    const partial = outcome === 'partial';
    const failedFailure = partial
      ? collectSteps.find((step) => step.status === 'failed')?.failure
      : undefined;

    // Raw persistence and normalization already happened per chunk in
    // `handleResult`; marking these steps here reflects that work honestly.
    for (const name of [NORMALIZE_STEP, PERSIST_STEP]) {
      const step = steps.find((candidate) => candidate.name === name);
      if (step === undefined || TERMINAL_STATUSES.has(step.status)) {
        continue;
      }
      if (step.status === 'pending') {
        this.taskStore.updateStep(step.id, { status: 'running', startedAt: now });
      }
      this.taskStore.updateStep(step.id, {
        status: 'completed',
        completedAt: now,
      });
    }

    const message = partial ? 'Collection finished with partial results' : 'Collection completed';
    this.clearRetryTimer(taskId);
    const finished = this.updateTask(taskId, {
      status: partial ? 'partial' : 'completed',
      progress: partial ? task.progress : 1,
      completedAt: now,
      lastActivityAt: now,
      lastProgressMessage: message,
      nextAttemptAt: null,
      ...(failedFailure === undefined
        ? { lastFailure: null, lastStage: null }
        : {
            lastFailure: failedFailure,
            lastStage: failedFailure.stage,
            attemptCount: failedFailure.attempt,
          }),
    });
    this.reporter.append(taskId, {
      at: now,
      level: partial ? 'warning' : 'info',
      type: partial ? 'progress' : 'completed',
      ...(failedFailure === undefined ? {} : { code: failedFailure.code }),
      message,
      stage: 'completion',
      data: { status: partial ? 'partial' : 'completed' },
    });
    this.emitTaskUpdated(finished);
    this.emitProgress(taskId, partial ? finished.progress : 1, message);
  }

  private transitionStep(stepId: string, target: TaskStatus, patch: UpdateStepInput): void {
    const step = this.findStepById(stepId);
    if (step === undefined) {
      return;
    }
    if (step.status === target) {
      this.taskStore.updateStep(stepId, patch);
      return;
    }
    if (canTransition(step.status, target)) {
      this.taskStore.updateStep(stepId, { ...patch, status: target });
      return;
    }
    if (canTransition(step.status, 'running')) {
      this.taskStore.updateStep(stepId, {
        status: 'running',
        startedAt: step.startedAt ?? this.timestamp(),
      });
      this.taskStore.updateStep(stepId, { ...patch, status: target });
      return;
    }
    this.taskStore.updateStep(stepId, patch);
  }

  private findStepById(stepId: string): ResearchTaskStep | undefined {
    const row = this.database.sqlite
      .prepare('SELECT job_id FROM task_job_steps WHERE id = ? LIMIT 1')
      .get(stepId) as { job_id: string } | undefined;
    if (row === undefined) {
      return undefined;
    }
    return this.taskStore.listSteps(row.job_id).find((step) => step.id === stepId);
  }

  private async sendPauseForExtensionTask(
    extensionTask: string,
    researchTaskId: string,
  ): Promise<void> {
    const sendControl = this.transport?.sendControl?.bind(this.transport);
    if (sendControl === undefined) {
      return;
    }
    try {
      await sendControl({ taskId: extensionTask, action: 'pause' });
    } catch (error) {
      const task = this.taskStore.getTask(researchTaskId);
      if (task === undefined) {
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.emitProgress(
        researchTaskId,
        task.progress,
        `Could not deliver pause to ${extensionTask}: ${message}`,
      );
    }
  }

  private maxUnprocessedChunkAttempt(extensionTask: string): number {
    let max = 0;
    for (const chunk of this.chunks.listByTask(extensionTask)) {
      if (chunk.processedAt === undefined && chunk.attemptCount > max) {
        max = chunk.attemptCount;
      }
    }
    return max;
  }

  private scheduleIngestionRetry(extensionTask: string, nextAttemptAt: string): void {
    this.clearIngestionTimer(extensionTask);
    const dueAt = Date.parse(nextAttemptAt);
    const delay = Number.isFinite(dueAt) ? Math.max(0, dueAt - this.now().getTime()) : 0;
    const timer = setTimeout(() => {
      this.ingestionTimers.delete(extensionTask);
      void this.replayUnprocessedChunks()
        .then(async () => {
          // When the chunk was already processed (for example a resume
          // control failed after the replay), still reconcile the extension
          // task from the failure state instead of waiting forever.
          if (this.ingestionTimers.has(extensionTask)) {
            return;
          }
          await this.maybeResumeAfterIngestionRecovery(extensionTask);
        })
        .catch((error: unknown) => {
          if (
            error instanceof Error &&
            /database connection is not open|database is closed/iu.test(error.message)
          ) {
            return;
          }
          console.error('[collection] failed to replay unprocessed chunks', error);
        });
    }, delay) as ReturnType<typeof setTimeout> & { unref?: () => void };
    timer.unref?.();
    this.ingestionTimers.set(extensionTask, timer);
  }

  private clearIngestionTimer(extensionTask: string): void {
    const timer = this.ingestionTimers.get(extensionTask);
    if (timer === undefined) {
      return;
    }
    clearTimeout(timer);
    this.ingestionTimers.delete(extensionTask);
  }

  private isIngestionFailure(failure: CollectionFailure | null | undefined): boolean {
    return (
      failure !== undefined &&
      failure !== null &&
      (failure.code === INGESTION_FAILURE_CODE || failure.kind === 'ingestion')
    );
  }

  private isIngestionStep(step: ResearchTaskStep | undefined): boolean {
    return (
      step !== undefined &&
      (this.isIngestionFailure(step.failure) || step.errorCode === INGESTION_FAILURE_CODE)
    );
  }

  private hasUnprocessedChunks(extensionTask: string): boolean {
    return this.chunks.listByTask(extensionTask).some((chunk) => chunk.processedAt === undefined);
  }

  private extensionTaskForStep(taskId: string, step: ResearchTaskStep): string {
    const platform = step.name.slice(COLLECT_STEP_PREFIX.length);
    return extensionTaskId(taskId, platform);
  }

  private ingestionRetryExtensionTasks(taskId: string): string[] {
    return this.taskStore
      .listSteps(taskId)
      .filter(
        (step) =>
          step.name.startsWith(COLLECT_STEP_PREFIX) &&
          step.status !== 'completed' &&
          step.status !== 'cancelled' &&
          step.status !== 'failed' &&
          this.isIngestionStep(step),
      )
      .map((step) => this.extensionTaskForStep(taskId, step));
  }

  private clearIngestionTimersForTask(taskId: string): void {
    for (const extensionTask of Array.from(this.ingestionTimers.keys())) {
      if (researchTaskIdOf(extensionTask) === taskId) {
        this.clearIngestionTimer(extensionTask);
      }
    }
  }

  private clearDeferredCompletionsForTask(taskId: string): void {
    for (const extensionTask of Array.from(this.deferredCompletions)) {
      if (researchTaskIdOf(extensionTask) === taskId) {
        this.deferredCompletions.delete(extensionTask);
      }
    }
  }

  /**
   * Re-arms or runs the chunk replay for extension tasks that failed at
   * ingestion. Never dispatches a fresh collect.task or clears diagnostics;
   * only a successful replay settles the failure through maybeResume.
   */
  private async triggerIngestionReplay(extensionTasks: readonly string[]): Promise<void> {
    const unique = [...new Set(extensionTasks)];
    if (unique.length === 0) {
      return;
    }
    for (const extensionTask of unique) {
      this.clearIngestionTimer(extensionTask);
    }
    try {
      await this.replayUnprocessedChunks();
    } catch (error) {
      this.warnSuppressed('failed to replay unprocessed collection chunks', error);
    }
    for (const extensionTask of unique) {
      if (this.ingestionTimers.has(extensionTask)) {
        continue;
      }
      try {
        await this.maybeResumeAfterIngestionRecovery(extensionTask);
      } catch (error) {
        this.warnSuppressed('failed to reconcile collection task after chunk replay', error);
      }
    }
  }

  private settleDeferredCompletion(
    extensionTask: string,
    researchTaskId: string,
    step: ResearchTaskStep | undefined,
  ): void {
    this.deferredCompletions.delete(extensionTask);
    const task = this.ensureRunning(researchTaskId);
    if (task === undefined || task.status === 'paused') {
      return;
    }
    if (step !== undefined && !TERMINAL_STATUSES.has(step.status)) {
      this.markStepRunning(step);
      this.transitionStep(step.id, 'completed', { completedAt: this.timestamp() });
      this.clearStepFailureFields(step.id);
    }
    this.reconcileTaskOutcome(researchTaskId);
  }

  /**
   * After a successful replay, resume a task that was paused by an ingestion
   * failure at the extension's checkpoint instead of dispatching a fresh run.
   * If the extension already reported completion while ingestion was pending,
   * settle from that deferred completion instead of clearing to running.
   */
  private async maybeResumeAfterIngestionRecovery(extensionTask: string): Promise<void> {
    const researchTaskId = researchTaskIdOf(extensionTask);
    const platform = platformOfExtensionTask(extensionTask);
    const task = this.taskStore.getTask(researchTaskId);
    if (task === undefined || TERMINAL_STATUSES.has(task.status) || task.status === 'paused') {
      return;
    }

    const steps = this.taskStore.listSteps(researchTaskId);
    const step =
      platform === undefined
        ? undefined
        : steps.find((candidate) => candidate.name === `${COLLECT_STEP_PREFIX}${platform}`);
    const ingestionFailure =
      this.isIngestionFailure(task.lastFailure) || this.isIngestionStep(step);
    if (!ingestionFailure) {
      return;
    }

    const stillUnprocessed = this.chunks
      .listByTask(extensionTask)
      .some((chunk) => chunk.processedAt === undefined);
    if (stillUnprocessed) {
      return;
    }

    this.clearIngestionTimer(extensionTask);
    this.clearRetryTimer(researchTaskId);

    if (this.deferredCompletions.has(extensionTask)) {
      this.settleDeferredCompletion(extensionTask, researchTaskId, step);
      return;
    }

    const sendControl = this.transport?.sendControl?.bind(this.transport);
    if (sendControl !== undefined) {
      try {
        await sendControl({ taskId: extensionTask, action: 'resume' });
      } catch (error) {
        // Leave the task retry_scheduled so the normal requeue timer can
        // recover it once the extension reconnects. Re-arm the ingestion timer
        // as well because the replay itself has completed.
        const latestTask = this.taskStore.getTask(researchTaskId) ?? task;
        if (latestTask.nextAttemptAt !== undefined) {
          this.scheduleIngestionRetry(extensionTask, latestTask.nextAttemptAt);
        }
        this.warnSuppressed('failed to resume collection task after chunk replay', error);
        return;
      }
    }

    if (step !== undefined && step.status === 'retry_scheduled') {
      this.transitionStep(step.id, 'running', {
        startedAt: step.startedAt ?? this.timestamp(),
        failure: null,
        errorCode: null,
      });
      this.clearStepFailureFields(step.id);
    }
    const currentTask = this.taskStore.getTask(researchTaskId) ?? task;
    if (currentTask.status === 'retry_scheduled') {
      this.reporter.clearFailure(researchTaskId, 'running');
    } else if (
      currentTask.status === 'running' &&
      this.isIngestionFailure(currentTask.lastFailure)
    ) {
      this.reporter.clearFailure(researchTaskId);
    }
  }

  private warnSuppressed(message: string, error: unknown): void {
    if (
      error instanceof Error &&
      /database connection is not open|database is closed/iu.test(error.message)
    ) {
      return;
    }
    console.warn(`[collection] ${message}`, error);
  }

  private scheduleRetryTimer(taskId: string, nextAttemptAt: string): void {
    this.clearRetryTimer(taskId);
    const dueAt = Date.parse(nextAttemptAt);
    const delay = Number.isFinite(dueAt) ? Math.max(0, dueAt - this.now().getTime()) : 0;
    const timer = setTimeout(() => {
      this.retryTimers.delete(taskId);
      void this.requeueRetryTasks().catch((error: unknown) => {
        if (
          error instanceof Error &&
          /database connection is not open|database is closed/iu.test(error.message)
        ) {
          return;
        }
        console.error('[collection] failed to requeue retry scheduled task', error);
      });
    }, delay) as ReturnType<typeof setTimeout> & { unref?: () => void };
    timer.unref?.();
    this.retryTimers.set(taskId, timer);
  }

  private clearRetryTimer(taskId: string): void {
    const timer = this.retryTimers.get(taskId);
    if (timer === undefined) {
      return;
    }
    clearTimeout(timer);
    this.retryTimers.delete(taskId);
  }

  private progressFor(task: ResearchTask, result: CollectResultPayload): number {
    const steps = this.taskStore.listSteps(task.id);
    if (steps.length === 0) {
      return task.progress;
    }

    const completed = steps.filter((step) => step.status === 'completed').length;
    const platform = platformOfExtensionTask(result.taskId) ?? result.platform;
    const active = steps.find((step) => step.name === `${COLLECT_STEP_PREFIX}${platform}`);

    let partial = 0;
    if (active !== undefined && active.status === 'running') {
      const stored = this.getStoredResultCountOfExtensionTask(result.taskId);
      const total = result.totalChunks;
      partial = total === undefined || total <= 0 ? 0.5 : Math.min(1, stored / Math.max(total, 1));
    }

    const progress = (completed + partial) / steps.length;
    return Math.min(0.99, Math.round(progress * 100) / 100);
  }

  private getStoredResultCountOfExtensionTask(extensionTask: string): number {
    const row = this.database.sqlite
      .prepare('SELECT COUNT(*) AS count FROM collection_result_chunks WHERE task_id = ?')
      .get(extensionTask) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  private pipelineDependencies(sourceId: string, now: string, marketId?: string): PipelineDeps {
    const db = this.database.db;
    const listings = new ListingRepository(db);
    const observations = new ObservationRepository(db);
    const evidence = new EvidenceRepository(db);
    const sellers = new SellerRepository(db);
    const matches = new MatchRepository(db);

    return {
      ...(marketId === undefined ? {} : { marketId }),
      listings: {
        upsert: (input) => listings.upsert(input),
        findByPlatformExternalId: (platform, externalId) =>
          listings.findByPlatformExternalId(platform, externalId),
      },
      sellers: {
        upsert: (input) =>
          sellers.upsert({
            id: input.id,
            platform: input.platform,
            externalId: input.externalId,
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.country === undefined ? {} : { country: input.country }),
            ...(input.shopUrl === undefined ? {} : { shopUrl: input.shopUrl }),
            ...(input.logoUrl === undefined ? {} : { logoUrl: input.logoUrl }),
            ...(input.bannerUrl === undefined ? {} : { bannerUrl: input.bannerUrl }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.announcement === undefined ? {} : { announcement: input.announcement }),
            ...(input.location === undefined ? {} : { location: input.location }),
            ...(input.currency === undefined ? {} : { currency: input.currency }),
            ...(input.salesCount === undefined ? {} : { salesCount: input.salesCount }),
            ...(input.reviewCount === undefined ? {} : { reviewCount: input.reviewCount }),
            ...(input.rating === undefined ? {} : { rating: input.rating }),
            ...(input.followerCount === undefined ? {} : { followerCount: input.followerCount }),
            ...(input.listingCount === undefined ? {} : { listingCount: input.listingCount }),
            ...(input.joinedYear === undefined ? {} : { joinedYear: input.joinedYear }),
            ...(input.profileUpdatedAt === undefined
              ? {}
              : { profileUpdatedAt: input.profileUpdatedAt }),
            ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          }),
        stats: (sellerId) => {
          const { listingCount, totalReviewCount, averageRating } =
            sellers.statsForSeller(sellerId);
          return averageRating === undefined
            ? { listingCount, totalReviewCount }
            : { listingCount, totalReviewCount, averageRating };
        },
        observe: (observation) =>
          sellers.observe({
            id: observation.id,
            sellerId: observation.sellerId,
            observedAt: observation.observedAt,
            listingCount: observation.listingCount,
            totalReviewCount: observation.totalReviewCount,
            averageRating: observation.averageRating,
            sourceId: observation.sourceId,
            ...(observation.evidenceId === undefined ? {} : { evidenceId: observation.evidenceId }),
          }),
      },
      matches: {
        insertMany: (proposals) =>
          matches.insertMany(
            proposals.map((proposal) => ({
              id: proposal.id,
              sourceListingId: proposal.sourceListingId,
              targetListingId: proposal.targetListingId,
              matchType: proposal.matchType,
              confidence: proposal.confidence,
              matchingMethod: proposal.matchingMethod,
            })),
          ),
      },
      matchCandidates: {
        findCandidates: (query) =>
          listings.findMatchCandidates(query).map((listing) => ({
            listingId: listing.id,
            platform: listing.platformId,
            externalId: listing.externalId,
            title: listing.title,
            ...(listing.category === undefined ? {} : { category: listing.category }),
            attributes: listing.attributes,
          })),
      },
      observations: {
        insert: (input) => observations.insert(input),
        insertOrIgnore: (input) => observations.insertOrIgnore(input),
      },
      evidence: {
        insertMany: (inputs) => evidence.insertMany(inputs),
      },
      reviews: {
        insertMany: (inputs) => {
          if (inputs.length === 0) {
            return;
          }
          db.insert(reviews)
            .values(
              inputs.map((input) => ({
                id: input.id,
                listingId: input.listingId,
                externalId: input.externalId,
                rating: input.rating,
                content: input.content,
                language: input.language ?? null,
                country: input.country ?? null,
                createdAt: input.createdAt,
                collectedAt: input.collectedAt,
                evidenceId: null,
              })),
            )
            .onConflictDoNothing()
            .run();
        },
      },
      sourceId,
      sourceType: 'marketplace',
      now,
    };
  }

  private updateTask(
    taskId: string,
    patch: Parameters<ResearchTaskStore['updateTask']>[1],
  ): ResearchTask {
    this.taskStore.updateTask(taskId, patch);
    const task = this.taskStore.getTask(taskId);
    if (task === undefined) {
      throw new CollectionServiceError('NOT_FOUND', `research task not found: ${taskId}`);
    }
    return task;
  }

  /**
   * A result/completion can arrive for a task that was persisted as `pending`
   * (for example after the desktop restarted while the extension kept running),
   * so promote it to `running` before applying a terminal transition.
   * Terminal and paused tasks are returned unchanged.
   */
  private ensureRunning(taskId: string): ResearchTask | undefined {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined || TERMINAL_STATUSES.has(task.status)) {
      return undefined;
    }
    if (
      task.status !== 'pending' &&
      task.status !== 'waiting_for_browser' &&
      task.status !== 'blocked' &&
      task.status !== 'retry_scheduled'
    ) {
      return task;
    }

    const updated = this.updateTask(taskId, {
      status: 'running',
      startedAt: task.startedAt ?? this.timestamp(),
      ...(task.nextAttemptAt === undefined ? {} : { nextAttemptAt: null }),
    });
    this.emitTaskUpdated(updated);
    return updated;
  }

  private markStepRunning(step: ResearchTaskStep): void {
    if (
      step.status === 'pending' ||
      step.status === 'waiting_for_browser' ||
      step.status === 'retry_scheduled' ||
      step.status === 'blocked'
    ) {
      this.transitionStep(step.id, 'running', { startedAt: this.timestamp() });
    }
  }

  /**
   * Administrative reset for collection steps parked in blocked/retry_scheduled
   * when a paused or parked task is resumed/started. Completed siblings are
   * never touched; blocked platforms are re-dispatched with clearAttention.
   */
  private resetRetryableStepsForResume(taskId: string): void {
    const update = this.database.sqlite.prepare(
      `UPDATE task_job_steps
          SET status = 'pending',
              started_at = NULL,
              completed_at = NULL,
              error = NULL,
              error_code = NULL,
              failure_json = NULL,
              output_json = NULL
        WHERE id = ? AND status IN ('blocked', 'retry_scheduled')`,
    );
    for (const step of this.taskStore.listSteps(taskId)) {
      if (!step.name.startsWith(COLLECT_STEP_PREFIX)) {
        continue;
      }
      if (step.status !== 'blocked' && step.status !== 'retry_scheduled') {
        continue;
      }
      // Ingestion failures are replayed locally; keep the failed step and its
      // diagnostics intact instead of turning it into a fresh dispatch.
      if (this.isIngestionStep(step)) {
        continue;
      }
      update.run(step.id);
      if (step.status === 'blocked') {
        this.attentionRetries.add(step.id);
      }
      this.resumeSteps.add(step.id);
      this.rerunSteps.delete(step.id);
    }
  }

  private clearStepFailureFields(stepId: string): void {
    this.database.sqlite
      .prepare(
        `UPDATE task_job_steps
            SET error = NULL,
                error_code = NULL,
                failure_json = NULL,
                output_json = NULL
          WHERE id = ?`,
      )
      .run(stepId);
  }

  private requireTask(taskId: string): ResearchTask {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined) {
      throw new AppError('INVALID_INPUT', `research task not found: ${taskId}`, {
        context: { reason: 'not_found', taskId },
      });
    }
    return task;
  }

  private emitTaskUpdated(task: ResearchTask): void {
    this.bus?.emit('research.task.updated', task);
  }

  private emitProgress(taskId: string, progress: number, message: string): void {
    const task = this.taskStore.getTask(taskId);
    this.bus?.emit('research.task.progress', {
      taskId,
      status: task?.status ?? 'running',
      progress,
      message,
    });
  }

  private timestamp(): string {
    return this.now().toISOString();
  }
}

/** Re-exported so the desktop bridge can type its event switch narrowly. */
export type { CollectionEvent };
