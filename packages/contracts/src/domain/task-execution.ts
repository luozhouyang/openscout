import { z } from 'zod';

import { AuthStateSchema } from './auth.ts';
import {
  IdSchema,
  IsoDateSchema,
  JsonObjectSchema,
  JsonValueSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  UrlSchema,
  type JsonObject,
} from '../schemas/primitives.ts';

/** Opaque, globally unique identifiers (§9). Never derive them from business fields. */
export const TaskIdSchema = IdSchema;
export const TaskAttemptIdSchema = IdSchema;
export const ExecutionIdSchema = IdSchema;
export const ResultBatchIdSchema = IdSchema;
export const MessageIdSchema = IdSchema;
export const RawRecordIdSchema = IdSchema;
export const ObservationIdSchema = IdSchema;
export const EvidenceIdSchema = IdSchema;

export type TaskId = z.infer<typeof TaskIdSchema>;
export type TaskAttemptId = z.infer<typeof TaskAttemptIdSchema>;
export type ExecutionId = z.infer<typeof ExecutionIdSchema>;
export type ResultBatchId = z.infer<typeof ResultBatchIdSchema>;
export type MessageId = z.infer<typeof MessageIdSchema>;
export type RawRecordId = z.infer<typeof RawRecordIdSchema>;
export type ObservationId = z.infer<typeof ObservationIdSchema>;
export type EvidenceId = z.infer<typeof EvidenceIdSchema>;

// ---------------------------------------------------------------------------
// Task (§10)
// ---------------------------------------------------------------------------

export const TaskStatusSchema = z.enum([
  'pending',
  'queued',
  'retry_scheduled',
  'running',
  'waiting_for_browser',
  'paused',
  'blocked',
  'cancel_requested',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskTypeSchema = z.enum([
  'collection.search_products',
  'collection.product_detail',
  'collection.shop_products',
  'collection.product_reviews',
  'collection.category_products',
  'collection.refresh_listings',
  'social.capture',
  'tracking.refresh',
  'review.analysis',
  'demo',
]);

export type TaskType = z.infer<typeof TaskTypeSchema>;

const CollectionInputFields = {
  /** Single target platform; legacy rows may only carry `platforms`. */
  platform: z.string().min(1).optional(),
  platforms: z.array(z.string().min(1)).min(1).optional(),
  action: z.string().min(1).optional(),
  goal: z.string().min(1).optional(),
  keyword: z.string().min(1).optional(),
  query: z.string().min(1).optional(),
  url: UrlSchema.optional(),
  shopUrl: UrlSchema.optional(),
  categoryUrl: UrlSchema.optional(),
  listingId: IdSchema.optional(),
  shopId: IdSchema.optional(),
  categoryId: IdSchema.optional(),
  externalId: IdSchema.optional(),
  listingIds: z.array(IdSchema).min(1).optional(),
  productId: IdSchema.optional(),
  marketId: z.string().trim().min(1).max(16).optional(),
  expectedCurrency: z.string().trim().length(3).optional(),
  maxItems: PositiveIntSchema.optional(),
  maxPages: z.number().int().positive().max(50).optional(),
  expectedAuthState: AuthStateSchema.optional(),
};

type CollectionInputValue = {
  platform?: string | undefined;
  platforms?: string[] | undefined;
} & Record<string, unknown>;

function refineHasPlatform(value: CollectionInputValue, ctx: z.RefinementCtx): boolean {
  if (value.platform === undefined && value.platforms === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['platform'],
      message: 'task input requires platform or platforms',
    });
    return false;
  }
  return true;
}

function refineRequiresAny(
  value: Record<string, unknown>,
  ctx: z.RefinementCtx,
  keys: readonly string[],
  message: string,
): void {
  if (!keys.some((key) => value[key] !== undefined)) {
    ctx.addIssue({ code: 'custom', path: [keys[0] ?? 'input'], message });
  }
}

function createCollectionInputSchema(
  requires: (value: CollectionInputValue, ctx: z.RefinementCtx) => void,
) {
  return z
    .object(CollectionInputFields)
    .catchall(JsonValueSchema)
    .superRefine((value, ctx) => {
      if (!refineHasPlatform(value, ctx)) {
        return;
      }
      requires(value, ctx);
    });
}

export const SearchProductsTaskInputSchema = createCollectionInputSchema((value, ctx) => {
  refineRequiresAny(
    value,
    ctx,
    ['keyword', 'query', 'goal'],
    'search_products requires a keyword, query or goal',
  );
});

export const ProductDetailTaskInputSchema = createCollectionInputSchema((value, ctx) => {
  refineRequiresAny(
    value,
    ctx,
    ['url', 'listingId', 'externalId', 'goal'],
    'product_detail requires a url, listingId, externalId or goal',
  );
});

export const ShopProductsTaskInputSchema = createCollectionInputSchema((value, ctx) => {
  refineRequiresAny(
    value,
    ctx,
    ['url', 'shopUrl', 'shopId', 'externalId', 'goal'],
    'shop_products requires a shop url, shopId, externalId or goal',
  );
});

export const ProductReviewsTaskInputSchema = createCollectionInputSchema((value, ctx) => {
  refineRequiresAny(
    value,
    ctx,
    ['url', 'listingId', 'externalId', 'goal'],
    'product_reviews requires a url, listingId, externalId or goal',
  );
});

export const CategoryProductsTaskInputSchema = createCollectionInputSchema((value, ctx) => {
  refineRequiresAny(
    value,
    ctx,
    ['url', 'categoryUrl', 'categoryId', 'keyword', 'query', 'goal'],
    'category_products requires a category url, categoryId, keyword or goal',
  );
});

export const RefreshListingsTaskInputSchema = createCollectionInputSchema((value, ctx) => {
  refineRequiresAny(
    value,
    ctx,
    ['listingIds', 'listingId', 'productId', 'url', 'goal'],
    'refresh_listings requires listingIds, productId, url or goal',
  );
});

export const SocialCaptureTaskInputSchema = z
  .object({
    platform: z.string().min(1).optional(),
    platformId: z.string().min(1).optional(),
    platforms: z.array(z.string().min(1)).min(1).optional(),
    query: z.string().min(1).optional(),
    goal: z.string().min(1).optional(),
    url: UrlSchema.optional(),
    target: JsonValueSchema.optional(),
    subject: JsonObjectSchema.optional(),
    depth: z.string().min(1).optional(),
    window: z.object({ from: IsoDateSchema, to: IsoDateSchema }).optional(),
    maxItems: PositiveIntSchema.optional(),
    maxPages: PositiveIntSchema.optional(),
    maxCommentsPerPost: PositiveIntSchema.optional(),
    maxComments: PositiveIntSchema.optional(),
  })
  .catchall(JsonValueSchema)
  .superRefine((value, ctx) => {
    if (
      value.platform === undefined &&
      value.platformId === undefined &&
      value.platforms === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['platform'],
        message: 'social.capture requires platform, platformId or platforms',
      });
    }
  });

export const TrackingRefreshTaskInputSchema = z
  .object({
    platform: z.string().min(1).optional(),
    platforms: z.array(z.string().min(1)).min(1).optional(),
    productId: IdSchema.optional(),
    listingId: IdSchema.optional(),
    listingIds: z.array(IdSchema).min(1).optional(),
    trackedProductIds: z.array(IdSchema).min(1).optional(),
    url: UrlSchema.optional(),
    goal: z.string().min(1).optional(),
  })
  .catchall(JsonValueSchema)
  .superRefine((value, ctx) => {
    refineRequiresAny(
      value,
      ctx,
      [
        'productId',
        'listingId',
        'listingIds',
        'trackedProductIds',
        'url',
        'goal',
        'platform',
        'platforms',
      ],
      'tracking.refresh requires a product, listing or platform target',
    );
  });

export const ReviewAnalysisTaskInputSchema = z
  .object({
    platform: z.string().min(1).optional(),
    platforms: z.array(z.string().min(1)).min(1).optional(),
    productId: IdSchema.optional(),
    listingId: IdSchema.optional(),
    reviewIds: z.array(IdSchema).min(1).optional(),
    url: UrlSchema.optional(),
    goal: z.string().min(1).optional(),
  })
  .catchall(JsonValueSchema)
  .superRefine((value, ctx) => {
    refineRequiresAny(
      value,
      ctx,
      ['productId', 'listingId', 'reviewIds', 'url', 'goal', 'platform', 'platforms'],
      'review.analysis requires a product, listing, review or platform target',
    );
  });

export const DemoTaskInputSchema = z.object({}).catchall(JsonValueSchema);

export const TASK_INPUT_SCHEMAS: Readonly<Record<TaskType, z.ZodType>> = {
  'collection.search_products': SearchProductsTaskInputSchema,
  'collection.product_detail': ProductDetailTaskInputSchema,
  'collection.shop_products': ShopProductsTaskInputSchema,
  'collection.product_reviews': ProductReviewsTaskInputSchema,
  'collection.category_products': CategoryProductsTaskInputSchema,
  'collection.refresh_listings': RefreshListingsTaskInputSchema,
  'social.capture': SocialCaptureTaskInputSchema,
  'tracking.refresh': TrackingRefreshTaskInputSchema,
  'review.analysis': ReviewAnalysisTaskInputSchema,
  demo: DemoTaskInputSchema,
};

export type TaskInput = JsonObject;
export type TaskInputForType<T extends TaskType> = z.infer<(typeof TASK_INPUT_SCHEMAS)[T]>;

/** Validates a task input against the schema registered for its task type. */
export function validateTaskInput(type: TaskType, input: unknown) {
  return TASK_INPUT_SCHEMAS[type].safeParse(input);
}

/** Parses a task input, throwing when it does not match the registered schema. */
export function parseTaskInput(type: TaskType, input: unknown): TaskInput {
  return TASK_INPUT_SCHEMAS[type].parse(input) as TaskInput;
}

export const TaskConfigSchema = z
  .object({
    maxItems: PositiveIntSchema.optional(),
    maxPages: z.number().int().positive().max(50).optional(),
    maxAttempts: z.number().int().positive().optional(),
    timeoutMs: PositiveIntSchema.optional(),
    leaseMs: PositiveIntSchema.optional(),
    heartbeatIntervalMs: PositiveIntSchema.optional(),
    pacingMs: NonNegativeIntSchema.optional(),
    concurrency: PositiveIntSchema.optional(),
    clearAttention: z.boolean().optional(),
  })
  .catchall(JsonValueSchema);

export type TaskConfig = z.infer<typeof TaskConfigSchema>;

export const TaskSchema = z
  .object({
    id: TaskIdSchema,
    type: TaskTypeSchema,
    legacyKind: z.string().min(1).optional(),
    name: z.string().min(1),

    status: TaskStatusSchema,
    priority: z.number().int(),

    input: JsonObjectSchema,
    config: TaskConfigSchema,
    /** Desktop-aggregated display projection in the inclusive 0–100 range. */
    progress: z.number().min(0).max(100).optional(),

    createdAt: IsoDateSchema,
    updatedAt: IsoDateSchema,

    startedAt: IsoDateSchema.optional(),
    completedAt: IsoDateSchema.optional(),
    cancelledAt: IsoDateSchema.optional(),

    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  })
  .superRefine((task, ctx) => {
    const parsed = TASK_INPUT_SCHEMAS[task.type].safeParse(task.input);
    if (parsed.success) {
      return;
    }
    for (const issue of parsed.error.issues) {
      ctx.addIssue({
        code: 'custom',
        path: ['input', ...issue.path],
        message: issue.message,
      });
    }
  });

export type Task = z.infer<typeof TaskSchema>;

// ---------------------------------------------------------------------------
// TaskAttempt (§11)
// ---------------------------------------------------------------------------

export const TaskAttemptStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export type TaskAttemptStatus = z.infer<typeof TaskAttemptStatusSchema>;

export const TaskAttemptSchema = z.object({
  id: TaskAttemptIdSchema,
  taskId: TaskIdSchema,

  /** One-based attempt number, unique per task. */
  attemptNumber: PositiveIntSchema,
  status: TaskAttemptStatusSchema,

  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),

  errorCode: z.string().min(1).optional(),
  errorMessage: z.string().min(1).optional(),

  createdAt: IsoDateSchema,
});

export type TaskAttempt = z.infer<typeof TaskAttemptSchema>;

// ---------------------------------------------------------------------------
// Execution (§12)
// ---------------------------------------------------------------------------

export const ExecutionTypeSchema = z.enum(['extension', 'local']);

export type ExecutionType = z.infer<typeof ExecutionTypeSchema>;

export const ExecutionStatusSchema = z.enum([
  'pending',
  'dispatched',
  'accepted',
  'running',
  'paused',
  'cancel_requested',
  'completed',
  'partial',
  'failed',
  'cancelled',
  'lost',
]);

export type ExecutionStatus = z.infer<typeof ExecutionStatusSchema>;

export const ExecutionSchema = z.object({
  id: ExecutionIdSchema,

  taskId: TaskIdSchema,
  attemptId: TaskAttemptIdSchema,

  executionType: ExecutionTypeSchema,
  platform: z.string().min(1),
  collectorType: z.string().min(1).optional(),

  status: ExecutionStatusSchema,

  executorId: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  tabId: z.number().int().optional(),

  checkpointVersion: NonNegativeIntSchema.optional(),
  checkpoint: JsonObjectSchema.optional(),
  leaseExpiresAt: IsoDateSchema.optional(),

  startedAt: IsoDateSchema.optional(),
  completedAt: IsoDateSchema.optional(),
  lastHeartbeatAt: IsoDateSchema.optional(),

  errorCode: z.string().min(1).optional(),
  errorMessage: z.string().min(1).optional(),

  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

export type Execution = z.infer<typeof ExecutionSchema>;

// ---------------------------------------------------------------------------
// ExecutionCheckpoint (§31)
// ---------------------------------------------------------------------------

export const ExecutionCheckpointSchema = z.object({
  version: NonNegativeIntSchema,
  sequence: NonNegativeIntSchema,

  currentPage: NonNegativeIntSchema.optional(),
  currentCursor: z.string().min(1).optional(),
  currentUrl: z.string().min(1).optional(),

  collectedCount: NonNegativeIntSchema,
  lastSuccessfulPage: NonNegativeIntSchema.optional(),

  collectorState: JsonObjectSchema.optional(),

  updatedAt: IsoDateSchema,
});

export type ExecutionCheckpoint = z.infer<typeof ExecutionCheckpointSchema>;

// ---------------------------------------------------------------------------
// ExecutionEvent (§17)
// ---------------------------------------------------------------------------

export const ExecutionEventTypeSchema = z.enum([
  'accepted',
  'started',
  'checkpoint',
  'progress',
  'heartbeat',
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

export type ExecutionEventType = z.infer<typeof ExecutionEventTypeSchema>;

export const ExecutionProgressSchema = z.object({
  completed: NonNegativeIntSchema.optional(),
  total: NonNegativeIntSchema.optional(),
  message: z.string().min(1).optional(),
});

export type ExecutionProgress = z.infer<typeof ExecutionProgressSchema>;

export const ExecutionEventSchema = z
  .object({
    eventId: IdSchema,

    taskId: TaskIdSchema,
    attemptId: TaskAttemptIdSchema,
    executionId: ExecutionIdSchema,

    type: ExecutionEventTypeSchema,

    timestamp: IsoDateSchema,

    sessionId: z.string().min(1).optional(),
    tabId: z.number().int().optional(),
    phase: z.string().min(1).optional(),
    pageIndex: NonNegativeIntSchema.optional(),
    recordsCollected: NonNegativeIntSchema.optional(),
    pendingBatches: NonNegativeIntSchema.optional(),
    checkpointVersion: NonNegativeIntSchema.optional(),
    checkpoint: JsonObjectSchema.optional(),
    leaseMs: PositiveIntSchema.optional(),

    progress: ExecutionProgressSchema.optional(),

    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  })
  .superRefine((event, ctx) => {
    if (event.type !== 'checkpoint') {
      return;
    }
    if (event.checkpointVersion === undefined || event.checkpointVersion < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['checkpointVersion'],
        message: 'checkpoint events require a monotonic checkpointVersion >= 1',
      });
    }
    if (event.checkpoint === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['checkpoint'],
        message: 'checkpoint events require a checkpoint payload',
      });
    }
  });

export type ExecutionEvent = z.infer<typeof ExecutionEventSchema>;

// ---------------------------------------------------------------------------
// ExecutionCommand / CommandAck (§24, §38.2, §60–§61)
// ---------------------------------------------------------------------------

export const ExecutionCommandTypeSchema = z.enum(['cancel', 'pause', 'resume', 'retry']);

export type ExecutionCommandType = z.infer<typeof ExecutionCommandTypeSchema>;

export const ExecutionCommandStateSchema = z.enum([
  'pending',
  'sent',
  'acked',
  'expired',
  'failed',
]);

export type ExecutionCommandState = z.infer<typeof ExecutionCommandStateSchema>;

export const ExecutionCommandSchema = z.object({
  id: IdSchema,
  taskId: TaskIdSchema,
  attemptId: TaskAttemptIdSchema,
  executionId: ExecutionIdSchema,
  type: ExecutionCommandTypeSchema,
  payload: JsonObjectSchema.default({}),
  state: ExecutionCommandStateSchema.optional(),
  createdAt: IsoDateSchema,
  expiresAt: IsoDateSchema.optional(),
  sentAt: IsoDateSchema.optional(),
  ackedAt: IsoDateSchema.optional(),
  errorCode: z.string().min(1).optional(),
  errorMessage: z.string().min(1).optional(),
});

export type ExecutionCommand = z.infer<typeof ExecutionCommandSchema>;

/**
 * Wire payload for `task.cancel/pause/resume` and `execution.command`.
 * Task/attempt/execution ids live on the v2 envelope; unknown fields pass
 * through so richer command payloads remain forward compatible.
 */
export const ExecutionCommandPayloadSchema = z
  .object({
    commandId: IdSchema,
    type: ExecutionCommandTypeSchema.optional(),
    payload: JsonObjectSchema.optional(),
    createdAt: IsoDateSchema.optional(),
    expiresAt: IsoDateSchema.optional(),
  })
  .catchall(JsonValueSchema);

export type ExecutionCommandPayload = z.infer<typeof ExecutionCommandPayloadSchema>;

export const CommandAckStatusSchema = z.enum(['accepted', 'already_received', 'rejected']);

export type CommandAckStatus = z.infer<typeof CommandAckStatusSchema>;

export const CommandAckSchema = z
  .object({
    commandId: IdSchema,
    commandType: ExecutionCommandTypeSchema.optional(),
    status: CommandAckStatusSchema.default('accepted'),
    ackedAt: IsoDateSchema.optional(),
    errorCode: z.string().min(1).optional(),
    errorMessage: z.string().min(1).optional(),
  })
  .catchall(JsonValueSchema);

export type CommandAck = z.infer<typeof CommandAckSchema>;

// ---------------------------------------------------------------------------
// Dispatch message (§14)
// ---------------------------------------------------------------------------

export const ExecutionResumeSchema = z.object({
  checkpointVersion: NonNegativeIntSchema.optional(),
  checkpoint: z.unknown().optional(),
});

export type ExecutionResume = z.infer<typeof ExecutionResumeSchema>;

export const ExecutionDispatchPayloadSchema = z.object({
  executionType: z.literal('extension'),

  platform: z.string().min(1),
  collectorType: z.string().min(1),
  action: z.string().min(1).optional(),

  input: JsonObjectSchema,
  config: JsonObjectSchema,

  resume: ExecutionResumeSchema.optional(),
  dispatchCommandId: IdSchema.optional(),
  leaseMs: PositiveIntSchema.optional(),
});

export type ExecutionDispatchPayload = z.infer<typeof ExecutionDispatchPayloadSchema>;

/** Alias for callers that refer to the dispatch payload generically. */
export const DispatchPayloadSchema = ExecutionDispatchPayloadSchema;
export type DispatchPayload = ExecutionDispatchPayload;

// ---------------------------------------------------------------------------
// ResultBatch (§15), ACK and reject (§16)
// ---------------------------------------------------------------------------

/** Hard per-frame wire limit from the channel protocol. */
export const RESULT_BATCH_MAX_FRAME_BYTES = 4 * 1024 * 1024;
/** Default documented batching limits; these are configurable, not hard caps. */
export const RESULT_BATCH_DEFAULT_MAX_RECORDS = 50;
export const RESULT_BATCH_DEFAULT_MAX_BYTES = 256 * 1024;

const PageIndexSchema = z.preprocess(
  (value) => (value === undefined || value === null ? 0 : value),
  NonNegativeIntSchema,
);

export const ResultBatchSchema = z
  .object({
    batchId: ResultBatchIdSchema,

    taskId: TaskIdSchema,
    attemptId: TaskAttemptIdSchema,
    executionId: ExecutionIdSchema,

    platform: z.string().min(1),
    collectorType: z.string().min(1),
    action: z.string().min(1).optional(),

    /** Normalized to 0 when omitted; NULL is never valid. */
    pageIndex: PageIndexSchema,
    chunkIndex: NonNegativeIntSchema,
    totalChunks: PositiveIntSchema.optional(),
    isFinal: z.boolean().optional(),

    pageUrl: UrlSchema.optional(),
    extractedAt: IsoDateSchema.optional(),
    collectedAt: IsoDateSchema.optional(),
    authState: AuthStateSchema.optional(),
    warnings: z.array(z.string().max(500)).optional(),

    schemaVersion: PositiveIntSchema,
    recordCount: NonNegativeIntSchema.optional(),
    payloadBytes: z.number().int().nonnegative().max(RESULT_BATCH_MAX_FRAME_BYTES).optional(),

    records: z.array(z.unknown()),
    nextCheckpoint: JsonObjectSchema.optional(),

    createdAt: IsoDateSchema,
  })
  .superRefine((batch, ctx) => {
    if (batch.totalChunks !== undefined && batch.chunkIndex >= batch.totalChunks) {
      ctx.addIssue({
        code: 'custom',
        path: ['chunkIndex'],
        message: 'chunkIndex must be lower than totalChunks',
      });
    }
  });

export type ResultBatch<T = unknown> = Omit<z.infer<typeof ResultBatchSchema>, 'records'> & {
  records: T[];
};

/** Payload alias matching the wire-level `result.batch` message shape. */
export const ResultBatchPayloadSchema = ResultBatchSchema;
export type ResultBatchPayload<T = unknown> = ResultBatch<T>;

/** Stable idempotency key: `executionId:pageIndex(0-default):chunkIndex`. */
export function resultBatchIdempotencyKey(input: {
  executionId: string;
  pageIndex?: number | undefined;
  chunkIndex: number;
}): string {
  const pageIndex = input.pageIndex === undefined || input.pageIndex === null ? 0 : input.pageIndex;
  return `${input.executionId}:${pageIndex}:${input.chunkIndex}`;
}

export const ResultBatchAckPayloadSchema = z.object({
  batchId: ResultBatchIdSchema,
  idempotencyKey: z.string().min(1),

  status: z.enum(['accepted', 'already_received']),

  receivedAt: IsoDateSchema,
});

export type ResultBatchAckPayload = z.infer<typeof ResultBatchAckPayloadSchema>;

export const ResultBatchRejectPayloadSchema = z.object({
  batchId: ResultBatchIdSchema,

  code: z.string().min(1),
  message: z.string().min(1),

  retryable: z.boolean(),
});

export type ResultBatchRejectPayload = z.infer<typeof ResultBatchRejectPayloadSchema>;
