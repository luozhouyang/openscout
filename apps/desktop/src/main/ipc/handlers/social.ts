import { readFile, stat } from 'node:fs/promises';

import {
  SocialPlatformSchema,
  type IpcInput,
  type IpcOutput,
  type SocialContentKind,
  type SocialImportError,
  type SocialImportInput,
  type SocialImportResult,
  type SocialPlatform,
  type SocialPostsListInput,
  type SocialPostsListResult,
  type SocialPostSummary,
  type SocialSignalSubjectType,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

/**
 * `social.*` IPC handlers.
 *
 * The import channel is the only write path: it reads one local Zeeschuimer
 * NDJSON export and hands the text to the core ingest service, which owns
 * parsing, deduplication, evidence and signals. The list channel only projects
 * posts that are already persisted, so an empty database renders an empty feed
 * instead of invented rows.
 *
 * Registration is intentionally not performed here; the router owns it.
 */

export const SOCIAL_IPC_CHANNELS = ['social.importExport', 'social.listPosts'] as const;

export type SocialIpcChannel = (typeof SOCIAL_IPC_CHANNELS)[number];

export type SocialIpcHandlers = {
  [K in SocialIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/** Upper bound on an import file; a larger export must be split by the user. */
export const SOCIAL_IMPORT_MAX_BYTES = 50 * 1024 * 1024;

/** Rows per list request when the renderer does not ask for a size. */
export const SOCIAL_POSTS_PAGE_SIZE = 50;

/** Upper bound so a spoofed IPC input cannot ask for the whole corpus. */
export const SOCIAL_POSTS_PAGE_SIZE_MAX = 200;

/** Hard ceiling on rows read for one page, across all platforms. */
const SOCIAL_POSTS_SCAN_MAX = 500;

const MAX_RESULT_WARNINGS = 50;
const MAX_RESULT_ERRORS = 100;
const MAX_RESULT_POST_IDS = 100;
const SUMMARY_TITLE_MAX = 500;
const SUMMARY_TEXT_MAX = 500;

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
}

/** The read surface these handlers need from `SocialPostRepository`. */
export interface SocialPostReadPort {
  search(query: string, limit?: number): SocialPostRow[];
  listByPlatform(platform: SocialPlatform, limit?: number): SocialPostRow[];
}

/** One import error as the ingest service reports it. */
export interface SocialIngestOutcomeError {
  code: string;
  message: string;
  line?: number | undefined;
  platform?: string | undefined;
  externalId?: string | undefined;
}

/** The bounded subset of `SocialIngestResult` the contract exposes. */
export interface SocialIngestOutcome {
  runId: string;
  status: 'completed' | 'partial' | 'failed';
  recordCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  warnings: readonly string[];
  errors: readonly SocialIngestOutcomeError[];
  postIds: readonly string[];
}

/** The mutable surface these handlers need from `SocialIngestService`. */
export interface SocialIngestPort {
  importZeeschuimer(input: {
    ndjson: string;
    subject?: { type: SocialSignalSubjectType; id: string };
    window?: { from: string; to: string };
    includeRaw?: boolean;
  }): Promise<SocialIngestOutcome>;
}

export interface SocialIpcDependencies {
  ingest: SocialIngestPort;
  posts: SocialPostReadPort;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…`;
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

function toResultError(error: SocialIngestOutcomeError): SocialImportError {
  return {
    code: error.code,
    message: error.message,
    ...(error.line === undefined ? {} : { line: error.line }),
    ...(error.platform === undefined ? {} : { platform: error.platform }),
    ...(error.externalId === undefined ? {} : { externalId: error.externalId }),
  };
}

/**
 * Reads the export after checking it is a regular file inside the size cap.
 *
 * Errors carry a stable `reason` context instead of the path: the renderer
 * needs to tell "missing" from "too large", but the path itself stays in the
 * main process.
 */
async function readImportFile(filePath: string): Promise<string> {
  let size: number;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      throw new AppError('INVALID_INPUT', 'The import path must point to a regular file.', {
        context: { reason: 'not_a_file' },
      });
    }
    size = info.size;
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    const reason =
      (error as NodeJS.ErrnoException | null | undefined)?.code === 'ENOENT'
        ? 'file_not_found'
        : 'file_unreadable';
    throw new AppError(
      'INVALID_INPUT',
      reason === 'file_not_found'
        ? 'The import file does not exist.'
        : 'The import file could not be read.',
      { context: { reason } },
    );
  }

  if (size > SOCIAL_IMPORT_MAX_BYTES) {
    throw new AppError(
      'INVALID_INPUT',
      `The import file is larger than the ${SOCIAL_IMPORT_MAX_BYTES / (1024 * 1024)} MiB limit.`,
      { context: { reason: 'file_too_large', sizeBytes: size, maxBytes: SOCIAL_IMPORT_MAX_BYTES } },
    );
  }

  try {
    return await readFile(filePath, 'utf8');
  } catch {
    throw new AppError('INVALID_INPUT', 'The import file could not be read.', {
      context: { reason: 'file_unreadable' },
    });
  }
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

export function createSocialIpcHandlers(dependencies: SocialIpcDependencies): SocialIpcHandlers {
  const { ingest, posts } = dependencies;

  return {
    'social.importExport': async (input: SocialImportInput): Promise<SocialImportResult> => {
      const ndjson = await readImportFile(input.filePath);
      const outcome = await ingest.importZeeschuimer({
        ndjson,
        ...(input.subject === undefined ? {} : { subject: input.subject }),
        ...(input.window === undefined ? {} : { window: input.window }),
        ...(input.includeRaw === undefined ? {} : { includeRaw: input.includeRaw }),
      });

      return {
        runId: outcome.runId,
        status: outcome.status,
        recordCount: outcome.recordCount,
        importedCount: outcome.importedCount,
        updatedCount: outcome.updatedCount,
        skippedCount: outcome.skippedCount,
        errorCount: outcome.errorCount,
        warnings: outcome.warnings.slice(0, MAX_RESULT_WARNINGS),
        errors: outcome.errors.slice(0, MAX_RESULT_ERRORS).map(toResultError),
        postIds: outcome.postIds.slice(0, MAX_RESULT_POST_IDS),
      };
    },

    'social.listPosts': async (input: SocialPostsListInput): Promise<SocialPostsListResult> => {
      const limit = Math.min(input.limit ?? SOCIAL_POSTS_PAGE_SIZE, SOCIAL_POSTS_PAGE_SIZE_MAX);
      const offset = Math.max(0, input.offset ?? 0);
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
  };
}
