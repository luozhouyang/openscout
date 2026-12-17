import {
  IdSchema,
  SocialCaptureRunStatusSchema,
  SocialCaptureRunSummarySchema,
  SocialCaptureSubjectSchema,
  SocialPlatformSchema,
  SocialStartCaptureInputSchema,
  SocialStartCaptureSessionInputSchema,
} from '@openscout/contracts';
import type {
  SocialCaptureRunDetail,
  SocialCaptureRunStatus,
  SocialCaptureRunSummary,
  SocialCommentSummary,
  SocialContentKind,
  SocialPlatform,
  SocialPostSummary,
  SocialPostsListInput,
  SocialPostsListResult,
  SocialStartCaptureInput,
  SocialStartCaptureSessionInput,
  SocialStartCaptureSessionResult,
  JsonValue,
} from '@openscout/contracts';
import type { SocialCommentRecord, SocialIngestRunRecord } from '@openscout/database';
import { AppError } from '@openscout/shared';
import type { AppErrorCode } from '@openscout/shared';

function isSocialPlatform(value: unknown): value is SocialPlatform {
  return (
    value === 'tiktok' ||
    value === 'pinterest' ||
    value === 'reddit' ||
    value === 'instagram' ||
    value === 'youtube' ||
    value === 'x'
  );
}

function isIsoTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)
  );
}

export function toSocialCaptureRunSummary(
  run: SocialIngestRunRecord,
): SocialCaptureRunSummary | undefined {
  const platform = run.platforms.find(isSocialPlatform);
  if (run.mode === undefined || platform === undefined) {
    return undefined;
  }
  const subject = SocialCaptureSubjectSchema.safeParse(run.subject);
  const query = typeof run.query === 'string' ? run.query.trim() : undefined;
  const candidate = {
    id: run.id,
    platform,
    mode: run.mode,
    status: run.status,
    ...(query !== undefined && query.length > 0 && query.length <= 200 ? { query } : {}),
    ...(subject.success ? { subject: subject.data } : {}),
    postCount: run.postCount,
    commentCount: run.commentCount,
    errorCount: run.errorCount,
    warnings: boundedWarnings(run.warnings),
    errors: boundedErrors(run.errors),
    ...(isIsoTimestamp(run.startedAt) ? { startedAt: run.startedAt } : {}),
    ...(isIsoTimestamp(run.completedAt) ? { completedAt: run.completedAt } : {}),
    createdAt: run.createdAt,
  };
  const parsed = SocialCaptureRunSummarySchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export const SOCIAL_IPC_CHANNELS = [
  'social.startCapture',
  'social.startSession',
  'social.cancelCapture',
  'social.getCapture',
  'social.listCaptures',
  'social.listPosts',
  'social.listComments',
] as const;

export type SocialIpcChannel = (typeof SOCIAL_IPC_CHANNELS)[number];

export interface SocialServiceHandlers {
  startCapture: (input: SocialStartCaptureInput) => Promise<SocialCaptureRunSummary>;
  startSession: (input: SocialStartCaptureSessionInput) => Promise<SocialStartCaptureSessionResult>;
  cancelCapture: (input: { runId: string }) => Promise<SocialCaptureRunSummary>;
  getCapture: (input: {
    runId: string;
    postLimit?: number | undefined;
    commentLimit?: number | undefined;
  }) => Promise<SocialCaptureRunDetail>;
  listCaptures: (input: {
    limit?: number | undefined;
    status?: SocialCaptureRunStatus | undefined;
  }) => Promise<{ runs: SocialCaptureRunSummary[]; truncated: boolean }>;
  listPosts: (input: SocialPostsListInput) => Promise<SocialPostsListResult>;
  listComments: (input: {
    postId: string;
    limit?: number | undefined;
  }) => Promise<{ comments: SocialCommentSummary[]; truncated: boolean }>;
}

/** Rows per list request when the renderer does not ask for a size. */
export const SOCIAL_POSTS_PAGE_SIZE = 50;

/** Upper bound so a spoofed IPC input cannot ask for the whole corpus. */
export const SOCIAL_POSTS_PAGE_SIZE_MAX = 200;

/** Capture runs per list request when the renderer does not ask for a size. */
export const SOCIAL_CAPTURES_PAGE_SIZE = 50;

/** Upper bound for the capture-run history. */
export const SOCIAL_CAPTURES_PAGE_SIZE_MAX = 200;

/** Posts embedded in one capture detail when the renderer does not ask for a size. */
export const SOCIAL_CAPTURE_POSTS_PAGE_SIZE = 50;

/** Upper bound for posts embedded in one capture detail. */
export const SOCIAL_CAPTURE_POSTS_PAGE_SIZE_MAX = 200;

/** Comments embedded in one capture detail when the renderer does not ask for a size. */
export const SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE = 100;

/** Upper bound for comments embedded in one capture detail. */
export const SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE_MAX = 500;

/** Comments returned for one post when the renderer does not ask for a size. */
export const SOCIAL_COMMENTS_PAGE_SIZE = 100;

/** Upper bound for comments returned for one post. */
export const SOCIAL_COMMENTS_PAGE_SIZE_MAX = 500;

/** Hard ceiling on posts read for one page, across all platforms. */
const SOCIAL_POSTS_SCAN_MAX = 500;

const SUMMARY_TITLE_MAX = 500;
const SUMMARY_TEXT_MAX = 500;
const COMMENT_TEXT_MAX = 20_000;

/** Diagnostics kept per run; the newest entries win. */
const SUMMARY_WARNINGS_MAX = 50;
const SUMMARY_ERRORS_MAX = 100;
const ERROR_CODE_MAX = 64;
const ERROR_MESSAGE_MAX = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedWarnings(warnings: readonly JsonValue[]): string[] {
  return warnings
    .filter((warning): warning is string => typeof warning === 'string' && warning.length > 0)
    .map((warning) => truncate(warning, ERROR_MESSAGE_MAX))
    .slice(-SUMMARY_WARNINGS_MAX);
}

function boundedErrors(errors: readonly JsonValue[]): { code: string; message: string }[] {
  const parsed: { code: string; message: string }[] = [];
  for (const error of errors) {
    if (!isRecord(error)) {
      continue;
    }
    const code = error['code'];
    if (typeof code !== 'string' || code.length === 0) {
      continue;
    }
    const message = error['message'];
    parsed.push({
      code: truncate(code, ERROR_CODE_MAX),
      // A stored error without a message cannot satisfy the summary contract;
      // surface the code rather than dropping the error or inventing prose.
      message:
        typeof message === 'string' && message.length > 0
          ? truncate(message, ERROR_MESSAGE_MAX)
          : truncate(code, ERROR_MESSAGE_MAX),
    });
  }
  return parsed.slice(-SUMMARY_ERRORS_MAX);
}

/**
 * The IPC error payload is a free-form code string, but `AppError`'s own union
 * predates the social workspace. The renderer only decodes the serialized
 * code, so this narrow, documented cast keeps the wire code `NOT_FOUND`
 * without widening a shared union for one caller.
 */
const RUN_NOT_FOUND_CODE = 'NOT_FOUND' as AppErrorCode;

/** Every platform the contract knows, so "all platforms" can be listed. */
export const SOCIAL_LIST_PLATFORMS: readonly SocialPlatform[] = SocialPlatformSchema.options;

/** A stored post; `SocialPostRecord` satisfies it. */
export interface SocialPostRow {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  kind: SocialContentKind;
  url: string;
  title?: string | undefined;
  text?: string | undefined;
  authorHandle?: string | undefined;
  publishedAt?: string | undefined;
  lastSeenAt: string;
  deletedAt?: string | undefined;
}

/** The read surface these handlers need from `SocialPostRepository`. */
export interface SocialPostReadPort {
  search(query: string, limit?: number): SocialPostRow[];
  listByPlatform(platform: SocialPlatform, limit?: number): SocialPostRow[];
  findByIds(ids: readonly string[]): readonly SocialPostRow[];
}

/**
 * The read surface these handlers need from `ListingRepository`.
 *
 * Only the product-scoped feed uses it; listing rows satisfy it.
 */
export interface ListingReadPort {
  listByProduct(productId: string, limit?: number): readonly { id: string }[];
}

/**
 * The read surface these handlers need from `SocialPostListingRepository`.
 *
 * The bridge rows are what connect a captured post to a product's listings.
 */
export interface SocialPostListingReadPort {
  listByListingIds(listingIds: readonly string[]): readonly { postId: string }[];
}

/** The read surface these handlers need from `SocialCommentRepository`. */
export interface SocialCommentReadPort {
  listByRun(runId: string, limit?: number): readonly SocialCommentRecord[];
  listByPost(postId: string, limit?: number): readonly SocialCommentRecord[];
}

/** The read surface these handlers need from `SocialIngestRunRepository`. */
export interface SocialRunReadPort {
  findById(id: string): SocialIngestRunRecord | undefined;
  list(input?: {
    status?: SocialCaptureRunSummary['status'];
    limit?: number;
  }): readonly SocialIngestRunRecord[];
}

/**
 * Capture lifecycle surface.
 *
 * The core `SocialCaptureService.startTask` returns `{ runId }`, while the
 * desktop container's gateway-facing `startTask` already returns the mapped
 * summary (`{ id, ... }`). Accepting the run id under either name lets the
 * container wire either implementation without an adapter; `cancel` may
 * return either the persisted record or a summary because the handler re-reads
 * the run anyway.
 */
export interface SocialCaptureControlPort {
  startTask(input: SocialStartCaptureInput): Promise<{ runId?: string; id?: string }>;
  cancel(runId: string): Promise<unknown>;
  /**
   * Fire-and-forget session start. Optional so a desktop built before this
   * channel reports `NOT_IMPLEMENTED` instead of sending nothing.
   */
  requestSession?(input: SocialStartCaptureSessionInput): Promise<{ requestId: string }>;
}

/**
 * Every dependency except posts is optional so a partially wired desktop
 * reports `NOT_IMPLEMENTED` instead of failing to boot. The container passes
 * the real repositories once Plan C is wired.
 */
export interface SocialDependencies {
  posts: SocialPostReadPort;
  comments?: SocialCommentReadPort;
  runs?: SocialRunReadPort;
  capture?: SocialCaptureControlPort;
  /** Needed only when `social.listPosts` is called with a `productId`. */
  listings?: ListingReadPort;
  /** Needed only when `social.listPosts` is called with a `productId`. */
  postListings?: SocialPostListingReadPort;
}

/** Guarantees a result never exceeds the contract's maximum length. */
function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function boundedLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(Math.max(Math.floor(value), 1), max);
}

function runNotFound(runId: string): AppError {
  return new AppError(RUN_NOT_FOUND_CODE, `social capture run not found: ${runId}`, {
    context: { runId },
  });
}

function missingService(channel: SocialIpcChannel): AppError {
  return new AppError('NOT_IMPLEMENTED', `${channel} is not available yet`);
}

function toSummary(row: SocialPostRow): SocialPostSummary {
  return {
    id: row.id,
    platform: row.platform,
    externalId: row.externalId,
    kind: row.kind,
    url: row.url,
    ...(row.title === undefined ? {} : { title: truncate(row.title, SUMMARY_TITLE_MAX) }),
    ...(row.text === undefined ? {} : { text: truncate(row.text, SUMMARY_TEXT_MAX) }),
    ...(row.authorHandle === undefined ? {} : { authorHandle: row.authorHandle }),
    ...(row.publishedAt === undefined ? {} : { publishedAt: row.publishedAt }),
    lastSeenAt: row.lastSeenAt,
  };
}

function toCommentSummary(row: SocialCommentRecord): SocialCommentSummary {
  return {
    id: row.id,
    postId: row.postId,
    platform: row.platform,
    externalId: row.externalId,
    ...(row.parentId === undefined ? {} : { parentId: row.parentId }),
    ...(row.text === undefined ? {} : { text: truncate(row.text, COMMENT_TEXT_MAX) }),
    ...(row.authorHandle === undefined ? {} : { authorHandle: row.authorHandle }),
    ...(row.publishedAt === undefined ? {} : { publishedAt: row.publishedAt }),
    collectedAt: row.collectedAt,
    evidenceIds: row.evidenceId === undefined ? [] : [row.evidenceId],
  };
}

/**
 * Maps a persisted run, or `undefined` when the row cannot be represented.
 *
 * The gateway's mapper already bounds diagnostics; re-applying the IPC caps
 * keeps the renderer contract independent of that projection (warnings 50,
 * errors 100, code 64, message 500) and never surfaces raw stacks or bodies.
 */
function boundedSummary(run: SocialIngestRunRecord): SocialCaptureRunSummary | undefined {
  const summary = toSocialCaptureRunSummary(run);
  if (summary === undefined) {
    return undefined;
  }
  return {
    ...summary,
    warnings: boundedWarnings(run.warnings),
    errors: boundedErrors(run.errors),
  };
}

/** Maps a persisted run, rejecting rows the summary contract cannot represent. */
function renderRun(run: SocialIngestRunRecord | undefined, runId: string): SocialCaptureRunSummary {
  const summary = run === undefined ? undefined : boundedSummary(run);
  if (summary === undefined) {
    throw runNotFound(runId);
  }
  return summary;
}

interface PostPage {
  rows: SocialPostRow[];
  /** True when the bounded read may have stopped before the corpus ended. */
  truncated: boolean;
}

/**
 * Reads up to `scanSize` rows for the filter. "All platforms" merges the
 * per-platform reads and sorts by last observation, so the newest posts stay
 * first without a repository-wide listing method.
 */
function readPostWindow(
  posts: SocialPostReadPort,
  filter: {
    platform?: SocialPlatform | undefined;
    query?: string | undefined;
    scanSize: number;
  },
): PostPage {
  const { platform, query, scanSize } = filter;

  if (query !== undefined) {
    const hits = posts.search(query, scanSize);
    const rows = platform === undefined ? hits : hits.filter((row) => row.platform === platform);
    return { rows, truncated: hits.length >= scanSize };
  }

  if (platform !== undefined) {
    const rows = posts.listByPlatform(platform, scanSize);
    return { rows, truncated: rows.length >= scanSize };
  }

  const rows: SocialPostRow[] = [];
  let truncated = false;
  for (const candidate of SOCIAL_LIST_PLATFORMS) {
    const platformRows = posts.listByPlatform(candidate, scanSize);
    if (platformRows.length >= scanSize) {
      truncated = true;
    }
    rows.push(...platformRows);
  }
  return { rows, truncated };
}

function newestFirst(left: SocialPostRow, right: SocialPostRow): number {
  const bySeen = right.lastSeenAt.localeCompare(left.lastSeenAt);
  return bySeen === 0 ? left.id.localeCompare(right.id) : bySeen;
}

function buildSocialService(dependencies: SocialDependencies): SocialServiceHandlers {
  const { posts, comments, runs, capture, listings, postListings } = dependencies;

  function requireRuns(channel: SocialIpcChannel): SocialRunReadPort {
    if (runs === undefined) {
      throw missingService(channel);
    }
    return runs;
  }

  function requireComments(channel: SocialIpcChannel): SocialCommentReadPort {
    if (comments === undefined) {
      throw missingService(channel);
    }
    return comments;
  }

  function requireCapture(channel: SocialIpcChannel): SocialCaptureControlPort {
    if (capture === undefined) {
      throw missingService(channel);
    }
    return capture;
  }

  function requireProductFilters(channel: SocialIpcChannel): {
    listings: ListingReadPort;
    postListings: SocialPostListingReadPort;
  } {
    if (listings === undefined || postListings === undefined) {
      throw missingService(channel);
    }
    return { listings, postListings };
  }

  /**
   * Posts linked to one product's listings.
   *
   * The post ↔ listing bridge is the only link source: a product with no
   * listings, or with no linked posts, yields an empty page rather than rows
   * inferred from titles. Deleted posts are skipped, filters are applied before
   * pagination so `total` is the filtered count, and pages are cut after
   * sorting so they stay newest-first.
   */
  function readProductPostPage(
    productId: string,
    filter: { platform?: SocialPlatform | undefined; query?: string | undefined },
    limit: number,
    offset: number,
  ): SocialPostsListResult {
    const readers = requireProductFilters('social.listPosts');
    const listingIds = readers.listings.listByProduct(productId).map((listing) => listing.id);
    const linkedPostIds = new Set(
      readers.postListings.listByListingIds(listingIds).map((link) => link.postId),
    );

    const query = filter.query?.toLowerCase();
    const rows = posts
      .findByIds([...linkedPostIds])
      .filter((row) => row.deletedAt === undefined)
      .filter((row) => filter.platform === undefined || row.platform === filter.platform)
      .filter(
        (row) =>
          query === undefined ||
          (row.title ?? '').toLowerCase().includes(query) ||
          (row.text ?? '').toLowerCase().includes(query),
      );
    const sorted = [...rows].sort(newestFirst);

    // The link lookup already bounds the corpus to this product's listings, so
    // no scan cap applies and no truncation warning is invented.
    return {
      items: sorted.slice(offset, offset + limit).map(toSummary),
      total: sorted.length,
      warnings: [],
    };
  }

  return {
    startCapture: async (input: SocialStartCaptureInput): Promise<SocialCaptureRunSummary> => {
      const controls = requireCapture('social.startCapture');
      const runReader = requireRuns('social.startCapture');

      const result = await controls.startTask(input);
      const runId = result.runId ?? result.id;
      if (runId === undefined) {
        throw new AppError(
          'INTERNAL_ERROR',
          'social capture service did not report the started run',
        );
      }
      // The service persists the run before returning; a missing row is an
      // internal fault, not a user error, and is never replaced with a stub.
      const run = runReader.findById(runId);
      if (run === undefined) {
        throw new AppError(
          'INTERNAL_ERROR',
          `social capture run could not be read after starting: ${runId}`,
        );
      }
      return renderRun(run, runId);
    },

    startSession: async (input): Promise<{ requestId: string }> => {
      const controls = requireCapture('social.startSession');
      if (controls.requestSession === undefined) {
        throw missingService('social.startSession');
      }
      // Fire-and-forget: no run is created here. The extension arms the active
      // social tab and the run appears only after its first session batch.
      const { requestId } = await controls.requestSession(input);
      return { requestId };
    },

    cancelCapture: async (input): Promise<SocialCaptureRunSummary> => {
      const controls = requireCapture('social.cancelCapture');
      const runReader = requireRuns('social.cancelCapture');

      if (runReader.findById(input.runId) === undefined) {
        throw runNotFound(input.runId);
      }
      await controls.cancel(input.runId);
      return renderRun(runReader.findById(input.runId), input.runId);
    },

    getCapture: async (input) => {
      const runReader = requireRuns('social.getCapture');
      const commentReader = requireComments('social.getCapture');

      const run = runReader.findById(input.runId);
      if (run === undefined) {
        throw runNotFound(input.runId);
      }
      const summary = renderRun(run, input.runId);

      const postLimit = boundedLimit(
        input.postLimit,
        SOCIAL_CAPTURE_POSTS_PAGE_SIZE,
        SOCIAL_CAPTURE_POSTS_PAGE_SIZE_MAX,
      );
      const commentLimit = boundedLimit(
        input.commentLimit,
        SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE,
        SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE_MAX,
      );

      // The lookup is bounded before it reaches SQLite: only the newest
      // `postLimit` ids are read, and the flag records that older ids exist.
      const postIds = run.postIds.slice(-postLimit);
      const postRows = posts.findByIds(postIds).filter((row) => row.deletedAt === undefined);

      // One extra row tells whether the bounded read cut the comment list.
      const commentRows = commentReader.listByRun(run.id, commentLimit + 1);
      const commentsTruncated = commentRows.length > commentLimit;

      return {
        run: summary,
        posts: postRows.slice(0, postLimit).map(toSummary),
        comments: commentRows.slice(0, commentLimit).map(toCommentSummary),
        truncated: run.postIds.length > postLimit || commentsTruncated,
      };
    },

    listCaptures: async (input) => {
      const runReader = requireRuns('social.listCaptures');
      const limit = boundedLimit(
        input.limit,
        SOCIAL_CAPTURES_PAGE_SIZE,
        SOCIAL_CAPTURES_PAGE_SIZE_MAX,
      );

      // Read one extra row so truncation is observable without a second query.
      const rows = runReader.list({
        ...(input.status === undefined ? {} : { status: input.status }),
        limit: limit + 1,
      });
      const summaries: SocialCaptureRunSummary[] = [];
      for (const row of rows) {
        const summary = boundedSummary(row);
        if (summary !== undefined) {
          summaries.push(summary);
        }
      }
      return { runs: summaries.slice(0, limit), truncated: rows.length > limit };
    },

    listPosts: async (input: SocialPostsListInput): Promise<SocialPostsListResult> => {
      const limit = Math.min(input.limit ?? SOCIAL_POSTS_PAGE_SIZE, SOCIAL_POSTS_PAGE_SIZE_MAX);
      const offset = Math.max(0, input.offset ?? 0);

      // A product filter reads through the post ↔ listing bridge instead of the
      // platform windows; the unfiltered path below is unchanged.
      if (input.productId !== undefined) {
        return readProductPostPage(
          input.productId,
          {
            ...(input.platform === undefined ? {} : { platform: input.platform }),
            ...(input.query === undefined ? {} : { query: input.query }),
          },
          limit,
          offset,
        );
      }

      const scanSize = Math.min(offset + limit, SOCIAL_POSTS_SCAN_MAX);

      const page = readPostWindow(posts, {
        ...(input.platform === undefined ? {} : { platform: input.platform }),
        ...(input.query === undefined ? {} : { query: input.query }),
        scanSize,
      });
      const rows = [...page.rows].sort(newestFirst);

      const warnings: string[] = [];
      if (page.truncated) {
        warnings.push(
          input.platform === undefined && input.query === undefined
            ? `Only the most recent ${scanSize} posts per platform were read; older posts are not counted.`
            : `Only the most recent ${scanSize} matching posts were read; older posts are not counted.`,
        );
      }

      return {
        items: rows.slice(offset, offset + limit).map(toSummary),
        total: rows.length,
        warnings,
      };
    },

    listComments: async (input) => {
      const commentReader = requireComments('social.listComments');
      const limit = boundedLimit(
        input.limit,
        SOCIAL_COMMENTS_PAGE_SIZE,
        SOCIAL_COMMENTS_PAGE_SIZE_MAX,
      );

      const rows = commentReader.listByPost(input.postId, limit + 1);
      return {
        comments: rows.slice(0, limit).map(toCommentSummary),
        truncated: rows.length > limit,
      };
    },
  };
}

export class SocialService {
  readonly startCapture: SocialServiceHandlers['startCapture'];
  readonly startSession: SocialServiceHandlers['startSession'];
  readonly cancelCapture: SocialServiceHandlers['cancelCapture'];
  readonly getCapture: SocialServiceHandlers['getCapture'];
  readonly listCaptures: SocialServiceHandlers['listCaptures'];
  readonly listPosts: SocialServiceHandlers['listPosts'];
  readonly listComments: SocialServiceHandlers['listComments'];
  constructor(dependencies: SocialDependencies) {
    const impl = buildSocialService(dependencies);
    this.startCapture = impl.startCapture;
    this.startSession = impl.startSession;
    this.cancelCapture = impl.cancelCapture;
    this.getCapture = impl.getCapture;
    this.listCaptures = impl.listCaptures;
    this.listPosts = impl.listPosts;
    this.listComments = impl.listComments;
  }
}
