import {
  SocialPlatformSchema,
  type IpcInput,
  type IpcOutput,
  type SocialContentKind,
  type SocialPlatform,
  type SocialPostsListInput,
  type SocialPostsListResult,
  type SocialPostSummary,
} from '@product-scout/contracts';

/**
 * `social.*` IPC handlers.
 *
 * Only the list channel exists today: it projects posts that are already
 * persisted, so an empty database renders an empty feed instead of invented
 * rows. Capture controls return with Plan C.
 *
 * Registration is intentionally not performed here; the router owns it.
 */

export const SOCIAL_IPC_CHANNELS = ['social.listPosts'] as const;

export type SocialIpcChannel = (typeof SOCIAL_IPC_CHANNELS)[number];

export type SocialIpcHandlers = {
  [K in SocialIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/** Rows per list request when the renderer does not ask for a size. */
export const SOCIAL_POSTS_PAGE_SIZE = 50;

/** Upper bound so a spoofed IPC input cannot ask for the whole corpus. */
export const SOCIAL_POSTS_PAGE_SIZE_MAX = 200;

/** Hard ceiling on rows read for one page, across all platforms. */
const SOCIAL_POSTS_SCAN_MAX = 500;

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

export interface SocialIpcDependencies {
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
  const { posts } = dependencies;

  return {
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
