import type {
  AuthState,
  CollectAction,
  CollectPlatform,
  CollectResultPayload,
  CollectionEvent,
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
  SellerRepository,
  reviews,
  type DatabaseHandle,
} from '@product-scout/database';
import { AppError, newId } from '@product-scout/shared';
import { SqliteTaskStore, type TaskStore } from '@product-scout/task-engine';

import type { EventBus } from '../events/event-bus.ts';
import type { RecordSearchSnapshotInput } from './keyword-service.ts';
import type { CollectedReviewBatch } from './review-analysis-service.ts';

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

export interface CollectionTransportRequest {
  taskId?: string;
  platform: CollectPlatform;
  action: CollectAction;
  query?: string;
  url: string;
  maxItems?: number;
  checkpoint?: string;
  /** Set only by `rerunStep`; terminal extension tasks reject unmarked re-accepts. */
  rerun?: boolean;
  /**
   * Set only by `retry` after the user handled a platform block; the
   * extension clears its persisted captcha/403 pause before collecting.
   */
  clearAttention?: boolean;
}

export interface CollectionTransportResult {
  taskId: string;
  chunkCount: number;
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
  sendTask(request: CollectionTransportRequest): Promise<CollectionTransportResult>;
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
  /** Defaults to a `SqliteTaskStore` over `database`. */
  taskStore?: TaskStore;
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
const NORMALIZE_STEP = 'normalize';
const PERSIST_STEP = 'persist';
const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set(COLLECT_PLATFORMS);

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

function isRetryableError(error: unknown): boolean {
  if (error instanceof AppError) {
    return error.retryable;
  }
  if (typeof error === 'object' && error !== null && 'retryable' in error) {
    return (error as { retryable?: unknown }).retryable === true;
  }
  return false;
}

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
  private readonly taskStore: TaskStore;
  private readonly bus: EventBus | undefined;
  private readonly transport: CollectionTransport | undefined;
  private readonly onListingsIngested: ((batch: CollectedListingBatch) => void) | undefined;
  private readonly onReviewsIngested: ((batch: CollectedReviewBatch) => void) | undefined;
  private readonly keywordSnapshots: KeywordSnapshotsPort | undefined;
  private readonly runPipeline: NonNullable<CollectionServiceOptions['pipeline']>;
  private readonly now: () => Date;
  private readonly createId: () => string;
  private readonly chunks: CollectionChunkRepository;
  /** Steps whose next dispatch must also clear the extension's platform pause. */
  private readonly attentionRetries = new Set<string>();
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
    this.taskStore = options.taskStore ?? new SqliteTaskStore(options.database.db);
    this.bus = options.events;
    this.transport = options.transport;
    this.onListingsIngested = options.onListingsIngested;
    this.onReviewsIngested = options.onReviewsIngested;
    this.keywordSnapshots = options.keywordSnapshots;
    this.runPipeline = options.pipeline ?? runDataPipeline;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? newId;
    this.chunks = new CollectionChunkRepository(options.database.db);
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

    const startedAt = task.startedAt ?? this.timestamp();
    const updated =
      task.status === 'running' ? task : this.updateTask(taskId, { status: 'running', startedAt });

    this.emitTaskUpdated(updated);
    this.emitProgress(taskId, 0, 'Collecting marketplace pages');
    this.ensureDispatch(taskId);

    return updated;
  }

  /**
   * Re-dispatches tasks parked in `waiting_for_browser` after the browser extension
   * reconnects. Extension task ids are stable, so re-sending is idempotent on
   * the extension side.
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

      const updated = this.updateTask(task.id, {
        status: 'running',
        startedAt: task.startedAt ?? this.timestamp(),
      });
      this.emitTaskUpdated(updated);
      this.emitProgress(task.id, updated.progress, 'Browser reconnected; resuming collection');
      this.ensureDispatch(task.id);
      resumed.push(task.id);
    }

    return resumed;
  }

  /**
   * Startup reconciliation. A task left `running` by a crash is paused and its
   * running steps are requeued through the task engine, so the UI never shows
   * a ghost running task. `waiting_for_browser` tasks are retried on the first
   * extension envelope instead of being failed.
   */
  recoverInterruptedTasks(): string[] {
    const paused: string[] = [];

    for (const task of this.taskStore.listRunnableTasks(1_000)) {
      // A session is driven by user browsing and extension batches, not by a
      // dispatch loop. Pausing it would make the next done marker unable to
      // finish the task, and a resume would wrongly dispatch collect.task.
      if (task.status !== 'running' || isSessionTaskId(task.id)) {
        continue;
      }

      const recovered = this.taskStore.recoverTask(task.id);
      const updated = this.taskStore.getTask(task.id);
      if (recovered.paused && updated !== undefined) {
        this.emitTaskUpdated(updated);
        this.emitProgress(
          task.id,
          updated.progress,
          'Recovered an interrupted collection task; resume when ready',
        );
        paused.push(task.id);
      }
    }

    return paused;
  }

  /** Resolves when the background dispatch loop for a task has settled. */
  async whenIdle(taskId: string): Promise<void> {
    await this.inFlight.get(taskId);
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
    if (task.status !== 'running' && task.status !== 'waiting_for_browser') {
      throw new AppError(
        'INVALID_INPUT',
        `cannot pause a task in status ${task.status}; cancel a queued task instead`,
      );
    }

    // Persist intent first so a crash before the envelope is delivered still
    // leaves the task paused and resumable.
    const paused = this.updateTask(taskId, { status: 'paused' });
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

    const resumed = this.updateTask(taskId, {
      status: 'running',
      startedAt: task.startedAt ?? this.timestamp(),
    });
    this.emitTaskUpdated(resumed);
    this.emitProgress(taskId, resumed.progress, 'Collection resumed from checkpoint');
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
    const cancelled = this.updateTask(taskId, {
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

    this.emitTaskUpdated(cancelled);
    this.emitProgress(taskId, cancelled.progress, 'Collection cancelled');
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
    if (TERMINAL_STATUSES.has(task.status)) {
      this.database.sqlite
        .prepare(
          `UPDATE research_tasks
              SET status = 'running',
                  completed_at = NULL,
                  started_at = COALESCE(started_at, ?)
            WHERE id = ?`,
        )
        .run(now, taskId);
    } else if (task.status === 'paused') {
      this.updateTask(taskId, { status: 'running', startedAt: task.startedAt ?? now });
    }

    this.database.sqlite
      .prepare(
        `UPDATE research_task_steps
            SET status = 'pending',
                started_at = NULL,
                completed_at = NULL,
                error = NULL,
                output_json = NULL,
                retry_count = retry_count + 1
          WHERE id = ? AND status IN ('failed', 'completed')`,
      )
      .run(stepId);

    if (isCollectStep) {
      const platform = step.name.slice(COLLECT_STEP_PREFIX.length);
      this.chunks.purgeByTask(extensionTaskId(taskId, platform));
    }

    const updatedTask = this.taskStore.getTask(taskId);
    if (updatedTask !== undefined) {
      this.emitTaskUpdated(updatedTask);
      this.emitProgress(taskId, updatedTask.progress, `Rerunning step ${step.name}`);
    }
    this.ensureDispatch(taskId);

    const rerun = this.taskStore.listSteps(taskId).find((candidate) => candidate.id === stepId);
    if (rerun === undefined) {
      throw new AppError('INTERNAL_ERROR', `research step disappeared after rerun: ${stepId}`);
    }
    return rerun;
  }

  /**
   * Restarts the failed collection steps of a failed task after the user
   * handled a captcha or access block in the browser.
   *
   * The next `collect.task` carries `clearAttention`, so the extension clears
   * its persisted pause for that platform before opening a page. Completed
   * steps are preserved; raw chunks for the retried platforms are purged so a
   * replay cannot mix runs. A failed task with no failed collection step (for
   * example a normalize failure) is not retryable here.
   */
  async retry(taskId: string): Promise<ResearchTask> {
    const task = this.requireTask(taskId);
    if (isSessionTaskId(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'session captures cannot be retried; start a new capture instead',
      );
    }
    if (task.status !== 'failed') {
      throw new AppError('INVALID_INPUT', `cannot retry a ${task.status} research task`);
    }
    if (this.inFlight.has(taskId)) {
      throw new AppError(
        'INVALID_INPUT',
        'cannot retry a task while it is still collecting; pause or cancel it first',
      );
    }

    const failedCollectSteps = this.taskStore
      .listSteps(taskId)
      .filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX) && step.status === 'failed');
    if (failedCollectSteps.length === 0) {
      throw new AppError('INVALID_INPUT', 'the task has no failed collection step to retry');
    }

    const now = this.timestamp();
    // The task state machine deliberately has no terminal -> running edge, so
    // the same administrative SQL path as `rerunStep` is used.
    this.database.sqlite
      .prepare(
        `UPDATE research_tasks
            SET status = 'running',
                completed_at = NULL,
                started_at = COALESCE(started_at, ?)
          WHERE id = ?`,
      )
      .run(now, taskId);

    for (const step of failedCollectSteps) {
      this.database.sqlite
        .prepare(
          `UPDATE research_task_steps
              SET status = 'pending',
                  started_at = NULL,
                  completed_at = NULL,
                  error = NULL,
                  output_json = NULL,
                  retry_count = retry_count + 1
            WHERE id = ? AND status = 'failed'`,
        )
        .run(step.id);
      this.attentionRetries.add(step.id);
      const platform = step.name.slice(COLLECT_STEP_PREFIX.length);
      this.chunks.purgeByTask(extensionTaskId(taskId, platform));
    }

    const updated = this.taskStore.getTask(taskId);
    if (updated === undefined) {
      throw new AppError('INTERNAL_ERROR', `research task disappeared after retry: ${taskId}`);
    }
    this.emitTaskUpdated(updated);
    this.emitProgress(taskId, updated.progress, 'Retrying after the platform block was handled');
    this.ensureDispatch(taskId);
    return updated;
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
      this.ensureQuickSteps(payload);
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

  private ensureQuickSteps(payload: QuickCollectPayload): void {
    const taskId = payload.quickId;
    const existing = new Set(this.taskStore.listSteps(taskId).map((step) => step.name));
    const required = [`${COLLECT_STEP_PREFIX}${payload.platform}`, NORMALIZE_STEP, PERSIST_STEP];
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
    const updated = this.updateTask(researchTaskId, { progress });
    this.emitTaskUpdated(updated);
    this.emitProgress(
      researchTaskId,
      progress,
      collectedMessage(result.action, collected, warnings),
    );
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
    const task = this.ensureRunning(researchTaskId);
    if (task === undefined) {
      return;
    }

    const step = this.taskStore
      .listSteps(researchTaskId)
      .find((candidate) => candidate.name === `${COLLECT_STEP_PREFIX}${platform}`);
    if (step !== undefined && !TERMINAL_STATUSES.has(step.status)) {
      this.markStepRunning(step);
      this.taskStore.updateStep(step.id, {
        status: 'completed',
        completedAt: this.timestamp(),
      });
    }

    this.finalizeIfCollected(researchTaskId);
  }

  /** Handles a `task.failed` event from the extension. */
  handleFailed(extensionTask: string, error: string): void {
    const researchTaskId = researchTaskIdOf(extensionTask);
    const platform = platformOfExtensionTask(extensionTask) ?? 'unknown';
    const task = this.ensureRunning(researchTaskId);
    if (task === undefined) {
      return;
    }

    const step = this.taskStore
      .listSteps(researchTaskId)
      .find((candidate) => candidate.name === `${COLLECT_STEP_PREFIX}${platform}`);
    if (step !== undefined && !TERMINAL_STATUSES.has(step.status)) {
      this.markStepRunning(step);
      this.taskStore.updateStep(step.id, {
        status: 'failed',
        error,
        completedAt: this.timestamp(),
      });
    }

    const updated = this.taskStore.getTask(researchTaskId);
    if (updated !== undefined) {
      this.emitTaskUpdated(updated);
      this.emitProgress(researchTaskId, updated.progress, error);
    }

    // Do not fail the whole research task while another platform is still
    // collecting. `finalizeIfCollected` turns the settled task into `partial`
    // when at least one platform succeeded, preserving its results.
    this.finalizeIfCollected(researchTaskId);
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

  private async dispatch(taskId: string): Promise<void> {
    const transport = this.transport;
    if (transport === undefined) {
      return;
    }

    try {
      const initial = this.taskStore.getTask(taskId);
      if (initial === undefined || TERMINAL_STATUSES.has(initial.status)) {
        return;
      }

      const collectSteps = this.taskStore
        .listSteps(taskId)
        .filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));

      for (const step of collectSteps) {
        const task = this.taskStore.getTask(taskId);
        if (task === undefined || TERMINAL_STATUSES.has(task.status)) {
          return;
        }
        if (task.status === 'paused') {
          return;
        }

        const platform = step.name.slice(COLLECT_STEP_PREFIX.length);
        const current = this.taskStore
          .listSteps(taskId)
          .find((candidate) => candidate.id === step.id);
        if (current === undefined || TERMINAL_STATUSES.has(current.status)) {
          continue;
        }
        if (current.status === 'pending' || current.status === 'waiting_for_browser') {
          this.taskStore.updateStep(current.id, {
            status: 'running',
            startedAt: this.timestamp(),
          });
        }

        try {
          const mode = task.input.mode ?? 'search';
          const action =
            mode === 'reviews' ? 'reviews' : mode === 'link' ? 'listing_detail' : 'search';
          // Consume the marker before sending so an extension re-dispatch
          // cannot silently clear a pause the user did not acknowledge again.
          const clearAttention = this.attentionRetries.delete(current.id);
          await transport.sendTask({
            taskId: extensionTaskId(taskId, platform),
            platform: platform as CollectPlatform,
            action,
            ...(mode === 'search' ? { query: task.input.goal } : {}),
            url:
              mode === 'search'
                ? searchUrlFor(platform, task.input.goal)
                : (task.input.url as string),
            ...(mode === 'reviews'
              ? { maxPages: REVIEW_MAX_PAGES, maxItems: REVIEW_MAX_ITEMS }
              : {}),
            ...(current.retryCount > 0 ? { rerun: true } : {}),
            ...(clearAttention ? { clearAttention: true } : {}),
          });
        } catch (error) {
          this.failStep(taskId, current.id, error);
          return;
        }

        // Cancellation/failure/pause can happen while the extension is working.
        // Never complete a step based on a task that is no longer runnable.
        const latestTask = this.taskStore.getTask(taskId);
        if (
          latestTask === undefined ||
          TERMINAL_STATUSES.has(latestTask.status) ||
          latestTask.status === 'paused' ||
          latestTask.status === 'waiting_for_browser'
        ) {
          return;
        }

        const latestStep = this.taskStore
          .listSteps(taskId)
          .find((candidate) => candidate.id === current.id);
        if (latestStep !== undefined && latestStep.status === 'running') {
          this.taskStore.updateStep(current.id, {
            status: 'completed',
            completedAt: this.timestamp(),
          });
        }
        this.finalizeIfCollected(taskId);
      }
    } catch (error) {
      // Dispatch errors are task failures, not worker crashes.
      try {
        this.failStep(taskId, '', error);
      } catch (persistError) {
        console.error('[collection] failed to record task failure', persistError);
      }
    }
  }

  private ensureDispatch(taskId: string): void {
    if (this.inFlight.has(taskId)) {
      return;
    }

    const run = this.dispatch(taskId)
      .catch((error: unknown) => {
        // Dispatch already converts failures into task state; this is a last
        // resort for a closed database during shutdown.
        console.error('[collection] dispatch failed outside task persistence', error);
      })
      .finally(() => {
        this.inFlight.delete(taskId);
      });
    this.inFlight.set(taskId, run);
  }

  private failStep(taskId: string, stepId: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const task = this.taskStore.getTask(taskId);
    if (task === undefined) {
      return;
    }

    const retryable = isRetryableError(error) && task.status === 'running';
    const step = this.taskStore.listSteps(taskId).find((candidate) => candidate.id === stepId);

    if (step !== undefined && !TERMINAL_STATUSES.has(step.status)) {
      if (retryable) {
        if (step.status !== 'waiting_for_browser') {
          this.markStepRunning(step);
          this.taskStore.updateStep(step.id, {
            status: 'waiting_for_browser',
            error: message,
          });
        }
      } else {
        this.markStepRunning(step);
        this.taskStore.updateStep(step.id, {
          status: 'failed',
          error: message,
          completedAt: this.timestamp(),
        });
      }
    }

    if (TERMINAL_STATUSES.has(task.status)) {
      return;
    }

    if (retryable) {
      this.markWaitingForBrowser(taskId, message);
      return;
    }

    this.failTask(taskId, error);
  }

  private markWaitingForBrowser(taskId: string, message: string): void {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined || task.status !== 'running') {
      return;
    }

    const waiting = this.updateTask(taskId, { status: 'waiting_for_browser' });
    this.emitTaskUpdated(waiting);
    this.emitProgress(taskId, waiting.progress, `Waiting for the browser extension: ${message}`);
  }

  private failTask(taskId: string, error: unknown): void {
    const task = this.taskStore.getTask(taskId);
    if (task === undefined || TERMINAL_STATUSES.has(task.status)) {
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    const failed = this.updateTask(taskId, {
      status: 'failed',
      completedAt: this.timestamp(),
    });
    this.emitTaskUpdated(failed);
    this.emitProgress(taskId, failed.progress, message);
  }

  /**
   * Settles a task once every collection step is terminal.
   *
   * - every platform completed -> `completed`
   * - at least one completed, at least one failed/cancelled -> `partial`
   * - no platform completed -> `failed` with the first platform error
   *
   * Waiting for every platform is what lets one marketplace fail without
   * discarding the results another one already produced.
   */
  private finalizeIfCollected(taskId: string): void {
    const task = this.ensureRunning(taskId);
    if (task === undefined) {
      return;
    }
    if (task.status === 'paused') {
      return;
    }

    const steps = this.taskStore.listSteps(taskId);
    const collectSteps = steps.filter((step) => step.name.startsWith(COLLECT_STEP_PREFIX));
    if (collectSteps.length === 0) {
      return;
    }

    const settled = collectSteps.every((step) => TERMINAL_STATUSES.has(step.status));
    if (!settled) {
      return;
    }

    const completedCount = collectSteps.filter((step) => step.status === 'completed').length;
    if (completedCount === 0) {
      const error =
        collectSteps.find((step) => step.error !== undefined)?.error ?? 'Collection failed';
      const failed = this.updateTask(taskId, {
        status: 'failed',
        completedAt: this.timestamp(),
      });
      this.emitTaskUpdated(failed);
      this.emitProgress(taskId, failed.progress, error);
      return;
    }

    const partial = completedCount < collectSteps.length;

    // Raw persistence and normalization already happened per chunk in
    // `handleResult`; marking these steps here reflects that work honestly.
    for (const name of [NORMALIZE_STEP, PERSIST_STEP]) {
      const step = steps.find((candidate) => candidate.name === name);
      if (step === undefined || TERMINAL_STATUSES.has(step.status)) {
        continue;
      }
      if (step.status === 'pending') {
        this.taskStore.updateStep(step.id, { status: 'running', startedAt: this.timestamp() });
      }
      this.taskStore.updateStep(step.id, {
        status: 'completed',
        completedAt: this.timestamp(),
      });
    }

    const finished = this.updateTask(taskId, {
      status: partial ? 'partial' : 'completed',
      ...(partial ? {} : { progress: 1 }),
      completedAt: this.timestamp(),
    });
    this.emitTaskUpdated(finished);
    this.emitProgress(
      taskId,
      partial ? finished.progress : 1,
      partial ? 'Collection finished with partial results' : 'Collection completed',
    );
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

  private updateTask(taskId: string, patch: Parameters<TaskStore['updateTask']>[1]): ResearchTask {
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
    if (task.status !== 'pending' && task.status !== 'waiting_for_browser') {
      return task;
    }

    const updated = this.updateTask(taskId, {
      status: 'running',
      startedAt: task.startedAt ?? this.timestamp(),
    });
    this.emitTaskUpdated(updated);
    return updated;
  }

  private markStepRunning(step: ResearchTaskStep): void {
    if (step.status === 'pending' || step.status === 'waiting_for_browser') {
      this.taskStore.updateStep(step.id, {
        status: 'running',
        startedAt: this.timestamp(),
      });
    }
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
