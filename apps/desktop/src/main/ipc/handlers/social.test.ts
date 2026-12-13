import {
  IpcMap,
  type JsonValue,
  type SocialCaptureRunSummary,
  type SocialStartCaptureInput,
} from '@product-scout/contracts';
import type { SocialCommentRecord, SocialIngestRunRecord } from '@product-scout/database';
import { describe, expect, it, vi } from 'vitest';

import {
  createSocialIpcHandlers,
  SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE,
  SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE_MAX,
  SOCIAL_CAPTURE_POSTS_PAGE_SIZE,
  SOCIAL_CAPTURE_POSTS_PAGE_SIZE_MAX,
  SOCIAL_CAPTURES_PAGE_SIZE,
  SOCIAL_CAPTURES_PAGE_SIZE_MAX,
  SOCIAL_COMMENTS_PAGE_SIZE,
  SOCIAL_COMMENTS_PAGE_SIZE_MAX,
  SOCIAL_IPC_CHANNELS,
  SOCIAL_POSTS_PAGE_SIZE,
  SOCIAL_POSTS_PAGE_SIZE_MAX,
  type ListingReadPort,
  type SocialCaptureControlPort,
  type SocialCommentReadPort,
  type SocialPostListingReadPort,
  type SocialPostReadPort,
  type SocialPostRow,
  type SocialRunReadPort,
} from './social.ts';
import { createIpcRouter, type IpcInvokeEvent } from '../router.ts';

const FILE_EVENT: IpcInvokeEvent = {
  senderFrame: { url: 'file:///app/out/renderer/index.html' },
};

function postRow(overrides: Partial<SocialPostRow> = {}): SocialPostRow {
  return {
    id: 'post-1',
    platform: 'tiktok',
    externalId: 'tt-1',
    kind: 'video',
    url: 'https://www.tiktok.com/@example/video/1',
    title: 'Acrylic wall art',
    text: 'A short caption',
    authorHandle: 'example',
    publishedAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function commentRecord(overrides: Partial<SocialCommentRecord> = {}): SocialCommentRecord {
  return {
    id: 'comment-1',
    postId: 'post-1',
    platform: 'reddit',
    externalId: 'reddit-comment-1',
    text: 'Where did you get this?',
    authorHandle: 'commenter',
    publishedAt: '2026-12-11T00:00:00.000Z',
    collectedAt: '2026-12-12T00:00:00.000Z',
    evidenceId: 'evidence-comment-1',
    ...overrides,
  };
}

function runRecord(overrides: Partial<SocialIngestRunRecord> = {}): SocialIngestRunRecord {
  return {
    id: 'run-1',
    kind: 'user-assisted',
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    mode: 'task',
    target: { kind: 'search', query: 'wall art' },
    subject: { type: 'keyword', id: 'keyword-1' },
    postCount: 2,
    commentCount: 1,
    postIds: ['post-1', 'post-2'],
    batchIds: ['batch-1'],
    query: 'wall art',
    platforms: ['reddit'],
    windowDeclared: false,
    status: 'running',
    recordCount: 3,
    importedCount: 3,
    updatedCount: 0,
    skippedCount: 0,
    errorCount: 0,
    cost: {},
    warnings: [],
    errors: [],
    startedAt: '2026-12-12T10:00:00.000Z',
    createdAt: '2026-12-12T10:00:00.000Z',
    ...overrides,
  };
}

function fakePosts(overrides: Partial<SocialPostReadPort> = {}): SocialPostReadPort {
  return {
    search: vi.fn<SocialPostReadPort['search']>(() => []),
    listByPlatform: vi.fn<SocialPostReadPort['listByPlatform']>(() => []),
    findByIds: vi.fn<SocialPostReadPort['findByIds']>(() => []),
    ...overrides,
  };
}

function fakeComments(overrides: Partial<SocialCommentReadPort> = {}): SocialCommentReadPort {
  return {
    listByRun: vi.fn<SocialCommentReadPort['listByRun']>(() => []),
    listByPost: vi.fn<SocialCommentReadPort['listByPost']>(() => []),
    ...overrides,
  };
}

function fakeRuns(overrides: Partial<SocialRunReadPort> = {}): SocialRunReadPort {
  return {
    findById: vi.fn<SocialRunReadPort['findById']>(() => undefined),
    list: vi.fn<SocialRunReadPort['list']>(() => []),
    ...overrides,
  };
}

function fakeListings(overrides: Partial<ListingReadPort> = {}): ListingReadPort {
  return {
    listByProduct: vi.fn<ListingReadPort['listByProduct']>(() => []),
    ...overrides,
  };
}

function fakePostListings(
  overrides: Partial<SocialPostListingReadPort> = {},
): SocialPostListingReadPort {
  return {
    listByListingIds: vi.fn<SocialPostListingReadPort['listByListingIds']>(() => []),
    ...overrides,
  };
}

function captureMocks() {
  return {
    startTask: vi.fn<SocialCaptureControlPort['startTask']>(async () => ({ runId: 'run-1' })),
    cancel: vi.fn<SocialCaptureControlPort['cancel']>(async () => undefined),
    requestSession: vi.fn<NonNullable<SocialCaptureControlPort['requestSession']>>(async () => ({
      requestId: 'session-request-1',
    })),
  };
}

function fakeCapture(overrides: Partial<SocialCaptureControlPort> = {}): SocialCaptureControlPort {
  return { ...captureMocks(), ...overrides };
}

const START_INPUT: SocialStartCaptureInput = {
  platform: 'reddit',
  target: { kind: 'search', query: 'ceramic mug' },
  depth: 'posts_metrics_comments',
  subject: { type: 'keyword', id: 'keyword-1' },
  maxItems: 10,
};

function expectedRunSummary(
  overrides: Partial<SocialCaptureRunSummary> = {},
): SocialCaptureRunSummary {
  return {
    id: 'run-1',
    platform: 'reddit',
    mode: 'task',
    status: 'running',
    query: 'wall art',
    subject: { type: 'keyword', id: 'keyword-1' },
    postCount: 2,
    commentCount: 1,
    errorCount: 0,
    warnings: [],
    errors: [],
    startedAt: '2026-12-12T10:00:00.000Z',
    createdAt: '2026-12-12T10:00:00.000Z',
    ...overrides,
  };
}

describe('social IPC surface', () => {
  it('exposes the six capture channels plus the existing list channels', () => {
    expect(SOCIAL_IPC_CHANNELS).toEqual([
      'social.startCapture',
      'social.startSession',
      'social.cancelCapture',
      'social.getCapture',
      'social.listCaptures',
      'social.listPosts',
      'social.listComments',
    ]);
  });

  it('registers every channel in the contract map', () => {
    for (const channel of SOCIAL_IPC_CHANNELS) {
      expect(IpcMap).toHaveProperty(channel);
    }
  });
});

describe('social.startCapture', () => {
  it('starts a capture through the core service and returns the persisted summary', async () => {
    const { startTask, cancel } = captureMocks();
    const runs = fakeRuns({ findById: () => runRecord() });
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs,
      capture: { startTask, cancel },
    });

    const result = await handlers['social.startCapture'](START_INPUT);

    expect(startTask).toHaveBeenCalledWith(START_INPUT);
    expect(result).toEqual(expectedRunSummary());
    expect(IpcMap['social.startCapture'].output.safeParse(result).success).toBe(true);
  });

  it('keeps optional run fields absent when the run has none', async () => {
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns({
        findById: () =>
          runRecord({
            mode: 'session',
            status: 'pending',
            target: undefined,
            subject: undefined,
            query: undefined,
            postCount: 0,
            commentCount: 0,
            postIds: [],
            startedAt: undefined,
            completedAt: undefined,
          }),
      }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.startCapture'](START_INPUT);

    expect(result.mode).toBe('session');
    expect(result.status).toBe('pending');
    expect(result).not.toHaveProperty('query');
    expect(result).not.toHaveProperty('subject');
    expect(result).not.toHaveProperty('startedAt');
    expect(result).not.toHaveProperty('completedAt');
  });

  it('reports NOT_IMPLEMENTED when the capture service is not wired', async () => {
    const handlers = createSocialIpcHandlers({ posts: fakePosts() });
    await expect(handlers['social.startCapture'](START_INPUT)).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});

describe('social.startSession', () => {
  const SESSION_INPUT = {
    platform: 'pinterest' as const,
    query: 'ceramic mug',
    subject: { type: 'keyword' as const, id: 'keyword-1' },
    caps: { maxItems: 20 },
  };

  it('forwards the request to the extension gateway and returns the request id', async () => {
    const { startTask, cancel, requestSession } = captureMocks();
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      capture: { startTask, cancel, requestSession },
    });

    const result = await handlers['social.startSession'](SESSION_INPUT);

    expect(requestSession).toHaveBeenCalledWith(SESSION_INPUT);
    expect(startTask).not.toHaveBeenCalled();
    expect(result).toEqual({ requestId: 'session-request-1' });
    expect(IpcMap['social.startSession'].output.safeParse(result).success).toBe(true);
  });

  it('reports NOT_IMPLEMENTED when the capture service is not wired', async () => {
    const handlers = createSocialIpcHandlers({ posts: fakePosts() });
    await expect(handlers['social.startSession'](SESSION_INPUT)).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});

describe('social.cancelCapture', () => {
  it('cancels through the core service and returns the persisted terminal run', async () => {
    const cancelled = runRecord({
      status: 'cancelled',
      completedAt: '2026-12-12T10:05:00.000Z',
    });
    const findById = vi
      .fn<SocialRunReadPort['findById']>()
      .mockReturnValueOnce(runRecord())
      .mockReturnValueOnce(cancelled);
    const { startTask, cancel } = captureMocks();
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns({ findById }),
      capture: { startTask, cancel },
    });

    const result = await handlers['social.cancelCapture']({ runId: 'run-1' });

    expect(cancel).toHaveBeenCalledWith('run-1');
    expect(result).toEqual(
      expectedRunSummary({
        status: 'cancelled',
        completedAt: '2026-12-12T10:05:00.000Z',
      }),
    );
  });

  it('rejects an unknown run with NOT_FOUND and never calls the service', async () => {
    const { startTask, cancel } = captureMocks();
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns(),
      capture: { startTask, cancel },
    });

    await expect(handlers['social.cancelCapture']({ runId: 'missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: expect.stringContaining('missing'),
    });
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('social.getCapture', () => {
  it('returns the run, bounded posts and bounded comments', async () => {
    const findByIds = vi.fn<SocialPostReadPort['findByIds']>(() => [
      postRow({ id: 'post-2', platform: 'reddit' }),
    ]);
    const listByRun = vi.fn<SocialCommentReadPort['listByRun']>(() => [
      commentRecord({ id: 'comment-1' }),
      commentRecord({ id: 'comment-2' }),
      commentRecord({ id: 'comment-3' }),
    ]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ findByIds }),
      comments: fakeComments({ listByRun }),
      runs: fakeRuns({ findById: () => runRecord() }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.getCapture']({
      runId: 'run-1',
      postLimit: 1,
      commentLimit: 2,
    });

    expect(findByIds).toHaveBeenCalledWith(['post-2']);
    expect(listByRun).toHaveBeenCalledWith('run-1', 3);
    expect(result.run).toEqual(expectedRunSummary());
    expect(result.posts.map((post) => post.id)).toEqual(['post-2']);
    expect(result.comments.map((comment) => comment.id)).toEqual(['comment-1', 'comment-2']);
    expect(result.comments[0]).toMatchObject({
      platform: 'reddit',
      evidenceIds: ['evidence-comment-1'],
    });
    expect(result.comments[0]).not.toHaveProperty('parentId');
    expect(result.truncated).toBe(true);
    expect(IpcMap['social.getCapture'].output.safeParse(result).success).toBe(true);
  });

  it('reads the default window and reports no truncation when everything fits', async () => {
    const findByIds = vi.fn<SocialPostReadPort['findByIds']>((ids) =>
      ids.map((id) => postRow({ id, platform: 'reddit' })),
    );
    const listByRun = vi.fn<SocialCommentReadPort['listByRun']>(() => [commentRecord()]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ findByIds }),
      comments: fakeComments({ listByRun }),
      runs: fakeRuns({ findById: () => runRecord() }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.getCapture']({ runId: 'run-1' });

    expect(findByIds).toHaveBeenCalledWith(
      runRecord().postIds.slice(-SOCIAL_CAPTURE_POSTS_PAGE_SIZE),
    );
    expect(listByRun).toHaveBeenCalledWith('run-1', SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE + 1);
    expect(result.posts).toHaveLength(2);
    expect(result.comments).toHaveLength(1);
    expect(result.truncated).toBe(false);
  });

  it('clamps both limits to their hard caps', async () => {
    const findByIds = vi.fn<SocialPostReadPort['findByIds']>(() => []);
    const listByRun = vi.fn<SocialCommentReadPort['listByRun']>(() => []);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ findByIds }),
      comments: fakeComments({ listByRun }),
      runs: fakeRuns({ findById: () => runRecord() }),
      capture: fakeCapture(),
    });

    await handlers['social.getCapture']({
      runId: 'run-1',
      postLimit: 10_000,
      commentLimit: 10_000,
    });

    // The run only has two post ids, so the read is bounded by both the cap
    // and the available ids.
    expect(findByIds).toHaveBeenCalledWith(
      runRecord().postIds.slice(-SOCIAL_CAPTURE_POSTS_PAGE_SIZE_MAX),
    );
    expect(listByRun).toHaveBeenCalledWith('run-1', SOCIAL_CAPTURE_COMMENTS_PAGE_SIZE_MAX + 1);
  });

  it('rejects an unknown run with NOT_FOUND and never reads posts or comments', async () => {
    const findByIds = vi.fn<SocialPostReadPort['findByIds']>(() => []);
    const listByRun = vi.fn<SocialCommentReadPort['listByRun']>(() => []);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ findByIds }),
      comments: fakeComments({ listByRun }),
      runs: fakeRuns(),
      capture: fakeCapture(),
    });

    await expect(handlers['social.getCapture']({ runId: 'missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(findByIds).not.toHaveBeenCalled();
    expect(listByRun).not.toHaveBeenCalled();
  });

  it('bounds stored warnings to 50 and errors to 100 without exposing invalid values', async () => {
    const warnings: JsonValue[] = [
      42,
      '',
      ...Array.from({ length: 60 }, (_, index) => `warning-${index}`),
    ];
    const errors: JsonValue[] = [
      { code: 'NO_MESSAGE' },
      'not-an-error',
      { code: '', message: 'missing code' },
      ...Array.from({ length: 120 }, (_, index) => ({
        code: `E${index}`,
        message: `message-${index}`,
      })),
    ];
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      comments: fakeComments(),
      runs: fakeRuns({ findById: () => runRecord({ warnings, errors, errorCount: 120 }) }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.getCapture']({ runId: 'run-1' });

    expect(result.run.warnings).toHaveLength(50);
    expect(result.run.warnings[0]).toBe('warning-10');
    expect(result.run.warnings.at(-1)).toBe('warning-59');
    expect(result.run.errors).toHaveLength(100);
    expect(result.run.errors[0]).toEqual({ code: 'E20', message: 'message-20' });
    expect(result.run.errors.at(-1)).toEqual({ code: 'E119', message: 'message-119' });
    expect(IpcMap['social.getCapture'].output.safeParse(result).success).toBe(true);
  });

  it('reports NOT_IMPLEMENTED when the comment reader is not wired', async () => {
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns({ findById: () => runRecord() }),
      capture: fakeCapture(),
    });

    await expect(handlers['social.getCapture']({ runId: 'run-1' })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});

describe('social.listCaptures', () => {
  it('lists newest runs with the default window and reports the extra row as truncated', async () => {
    const list = vi.fn<SocialRunReadPort['list']>(() => [
      runRecord({ id: 'run-3', status: 'completed' }),
      runRecord({ id: 'run-2', status: 'failed' }),
      runRecord({ id: 'run-1', status: 'running' }),
    ]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns({ list }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.listCaptures']({});

    expect(list).toHaveBeenCalledWith({ limit: SOCIAL_CAPTURES_PAGE_SIZE + 1 });
    expect(result.runs.map((run) => run.id)).toEqual(['run-3', 'run-2', 'run-1']);
    expect(result.truncated).toBe(false);
  });

  it('passes the status filter and marks a cut read', async () => {
    const list = vi.fn<SocialRunReadPort['list']>(() => [
      runRecord({ id: 'run-2', status: 'completed' }),
      runRecord({ id: 'run-1', status: 'completed' }),
      runRecord({ id: 'run-0', status: 'completed' }),
    ]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns({ list }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.listCaptures']({ limit: 2, status: 'completed' });

    expect(list).toHaveBeenCalledWith({ limit: 3, status: 'completed' });
    expect(result.runs).toHaveLength(2);
    expect(result.truncated).toBe(true);
  });

  it('clamps the limit to the hard cap and skips non-renderable legacy runs', async () => {
    const list = vi.fn<SocialRunReadPort['list']>(() => [
      runRecord({ id: 'run-1' }),
      runRecord({ id: 'legacy', mode: undefined }),
    ]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      runs: fakeRuns({ list }),
      capture: fakeCapture(),
    });

    const result = await handlers['social.listCaptures']({ limit: 10_000 });

    expect(list).toHaveBeenCalledWith({ limit: SOCIAL_CAPTURES_PAGE_SIZE_MAX + 1 });
    expect(result.runs.map((run) => run.id)).toEqual(['run-1']);
    expect(result.truncated).toBe(false);
  });
});

describe('social.listComments', () => {
  it('lists comments for one post with the default window', async () => {
    const listByPost = vi.fn<SocialCommentReadPort['listByPost']>(() => [
      commentRecord({ id: 'comment-2' }),
      commentRecord({ id: 'comment-1', evidenceId: undefined }),
    ]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      comments: fakeComments({ listByPost }),
    });

    const result = await handlers['social.listComments']({ postId: 'post-1' });

    expect(listByPost).toHaveBeenCalledWith('post-1', SOCIAL_COMMENTS_PAGE_SIZE + 1);
    expect(result.comments.map((comment) => comment.id)).toEqual(['comment-2', 'comment-1']);
    expect(result.comments[1]).not.toHaveProperty('evidenceId');
    expect(result.comments[1]?.evidenceIds).toEqual([]);
    expect(result.truncated).toBe(false);
    expect(IpcMap['social.listComments'].output.safeParse(result).success).toBe(true);
  });

  it('clamps the limit to the hard cap and reports truncation', async () => {
    const rows = Array.from({ length: SOCIAL_COMMENTS_PAGE_SIZE_MAX + 1 }, (_, index) =>
      commentRecord({ id: `comment-${index}` }),
    );
    const listByPost = vi.fn<SocialCommentReadPort['listByPost']>(() => rows);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts(),
      comments: fakeComments({ listByPost }),
    });

    const result = await handlers['social.listComments']({ postId: 'post-1', limit: 10_000 });

    expect(listByPost).toHaveBeenCalledWith('post-1', SOCIAL_COMMENTS_PAGE_SIZE_MAX + 1);
    expect(result.comments).toHaveLength(SOCIAL_COMMENTS_PAGE_SIZE_MAX);
    expect(result.truncated).toBe(true);
  });

  it('reports NOT_IMPLEMENTED when comments are not wired', async () => {
    const handlers = createSocialIpcHandlers({ posts: fakePosts() });
    await expect(handlers['social.listComments']({ postId: 'post-1' })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});

describe('social.listPosts', () => {
  it('lists a platform newest first and clamps the page size', async () => {
    const listByPlatform = vi.fn<SocialPostReadPort['listByPlatform']>(() => [postRow()]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ listByPlatform }),
    });

    const result = await handlers['social.listPosts']({ platform: 'tiktok', limit: 10_000 });

    expect(listByPlatform).toHaveBeenCalledWith('tiktok', SOCIAL_POSTS_PAGE_SIZE_MAX);
    expect(result).toEqual({
      items: [
        {
          id: 'post-1',
          platform: 'tiktok',
          externalId: 'tt-1',
          kind: 'video',
          url: 'https://www.tiktok.com/@example/video/1',
          title: 'Acrylic wall art',
          text: 'A short caption',
          authorHandle: 'example',
          publishedAt: '2026-12-01T00:00:00.000Z',
          lastSeenAt: '2026-12-10T00:00:00.000Z',
        },
      ],
      total: 1,
      warnings: [],
    });
  });

  it('searches by query with the default page size', async () => {
    const search = vi.fn<SocialPostReadPort['search']>(() => [postRow()]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ search }),
    });

    const result = await handlers['social.listPosts']({ query: 'wall art' });

    expect(search).toHaveBeenCalledWith('wall art', SOCIAL_POSTS_PAGE_SIZE);
    expect(result.items).toHaveLength(1);
  });

  it('merges every platform and sorts by last seen when no filter is given', async () => {
    const rows: Record<string, SocialPostRow[]> = {
      tiktok: [postRow({ id: 'tt', lastSeenAt: '2026-12-05T00:00:00.000Z' })],
      pinterest: [
        postRow({ id: 'pin', platform: 'pinterest', lastSeenAt: '2026-12-09T00:00:00.000Z' }),
      ],
      reddit: [postRow({ id: 'rd', platform: 'reddit', lastSeenAt: '2026-12-01T00:00:00.000Z' })],
    };
    const listByPlatform = vi.fn<SocialPostReadPort['listByPlatform']>(
      (platform) => rows[platform] ?? [],
    );
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ listByPlatform }),
    });

    const result = await handlers['social.listPosts']({ limit: 10 });

    expect(listByPlatform.mock.calls.map(([platform]) => platform)).toEqual([
      'tiktok',
      'pinterest',
      'reddit',
      'instagram',
      'youtube',
      'x',
    ]);
    expect(result.items.map((item) => item.id)).toEqual(['pin', 'tt', 'rd']);
    expect(result.total).toBe(3);
  });

  it('keeps an empty database empty and warns when the read was capped', async () => {
    const empty = createSocialIpcHandlers({
      posts: fakePosts(),
    });
    await expect(empty['social.listPosts']({})).resolves.toEqual({
      items: [],
      total: 0,
      warnings: [],
    });

    const capped = createSocialIpcHandlers({
      posts: fakePosts({
        listByPlatform: (platform, limit) =>
          platform === 'tiktok'
            ? [postRow({ id: 'a' }), postRow({ id: 'b' })]
            : Array.from({ length: limit ?? 0 }, (_, index) =>
                postRow({ id: `${platform}-${index}`, platform }),
              ),
      }),
    });
    const result = await capped['social.listPosts']({ platform: 'tiktok', limit: 2 });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('most recent 2');
  });

  it('paginates the sorted merged list', async () => {
    const listByPlatform = vi.fn<SocialPostReadPort['listByPlatform']>((platform) =>
      platform === 'tiktok'
        ? [
            postRow({ id: 'a', lastSeenAt: '2026-12-09T00:00:00.000Z' }),
            postRow({ id: 'b', lastSeenAt: '2026-12-08T00:00:00.000Z' }),
            postRow({ id: 'c', lastSeenAt: '2026-12-07T00:00:00.000Z' }),
          ]
        : [],
    );
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ listByPlatform }),
    });

    const result = await handlers['social.listPosts']({ platform: 'tiktok', limit: 1, offset: 1 });

    expect(listByPlatform).toHaveBeenCalledWith('tiktok', 2);
    expect(result.items.map((item) => item.id)).toEqual(['b']);
    expect(result.total).toBe(3);
  });

  it('filters posts linked to a product when productId is supplied', async () => {
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({
        findByIds: (ids) => ids.map((id) => postRow({ id, platform: 'reddit' })),
      }),
      listings: fakeListings({ listByProduct: () => [{ id: 'l1' }] }),
      postListings: fakePostListings({ listByListingIds: () => [{ postId: 'p1' }] }),
    });

    const result = await handlers['social.listPosts']({ productId: 'prod-1' });

    expect(result.items.map((item) => item.id)).toEqual(['p1']);
    expect(result.total).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(IpcMap['social.listPosts'].input.safeParse({ productId: 'prod-1' }).success).toBe(true);
    expect(IpcMap['social.listPosts'].output.safeParse(result).success).toBe(true);
  });

  it('skips deleted posts, sorts newest first and pages after filtering', async () => {
    const listByProduct = vi.fn<ListingReadPort['listByProduct']>(() => [
      { id: 'l1' },
      { id: 'l2' },
    ]);
    const listByListingIds = vi.fn<SocialPostListingReadPort['listByListingIds']>(() => [
      { postId: 'p1' },
      { postId: 'p2' },
      { postId: 'p3' },
    ]);
    const findByIds = vi.fn<SocialPostReadPort['findByIds']>(() => [
      postRow({ id: 'p1', lastSeenAt: '2026-12-01T00:00:00.000Z' }),
      postRow({ id: 'p2', lastSeenAt: '2026-12-09T00:00:00.000Z' }),
      postRow({
        id: 'p3',
        lastSeenAt: '2026-12-05T00:00:00.000Z',
        deletedAt: '2026-12-06T00:00:00.000Z',
      }),
    ]);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ findByIds }),
      listings: fakeListings({ listByProduct }),
      postListings: fakePostListings({ listByListingIds }),
    });

    const result = await handlers['social.listPosts']({
      productId: 'prod-1',
      limit: 1,
      offset: 1,
    });

    expect(listByProduct).toHaveBeenCalledWith('prod-1');
    expect(listByListingIds).toHaveBeenCalledWith(['l1', 'l2']);
    expect(result.items.map((item) => item.id)).toEqual(['p1']);
    expect(result.total).toBe(2);
  });

  it('returns an empty product feed when the product has no linked posts', async () => {
    const findByIds = vi.fn<SocialPostReadPort['findByIds']>(() => []);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({ findByIds }),
      listings: fakeListings(),
      postListings: fakePostListings(),
    });

    const result = await handlers['social.listPosts']({ productId: 'prod-empty' });

    expect(result).toEqual({ items: [], total: 0, warnings: [] });
  });

  it('reports NOT_IMPLEMENTED when the product link readers are not wired', async () => {
    const handlers = createSocialIpcHandlers({ posts: fakePosts() });

    await expect(handlers['social.listPosts']({ productId: 'prod-1' })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });

  it('omits absent fields and truncates a long summary text within the contract bound', async () => {
    const longText = 'x'.repeat(900);
    const handlers = createSocialIpcHandlers({
      posts: fakePosts({
        listByPlatform: () => [
          postRow({
            id: 'post-2',
            title: undefined,
            text: longText,
            authorHandle: undefined,
            publishedAt: undefined,
          }),
        ],
      }),
    });

    const [summary] = (await handlers['social.listPosts']({ platform: 'tiktok' })).items;

    expect(summary).toBeDefined();
    expect(summary).not.toHaveProperty('title');
    expect(summary).not.toHaveProperty('authorHandle');
    expect(summary).not.toHaveProperty('publishedAt');
    expect(summary?.text).toHaveLength(500);
    expect(summary?.text?.endsWith('…')).toBe(true);
    expect(
      IpcMap['social.listPosts'].output.safeParse({ items: [summary], total: 1, warnings: [] })
        .success,
    ).toBe(true);
  });
});

describe('social IPC registration', () => {
  function createRouter() {
    return createIpcRouter(
      {
        social: createSocialIpcHandlers({
          posts: fakePosts({ listByPlatform: () => [postRow()] }),
          comments: fakeComments({
            listByRun: () => [commentRecord()],
            listByPost: () => [commentRecord()],
          }),
          runs: fakeRuns({
            findById: () => runRecord(),
            list: () => [runRecord()],
          }),
          capture: fakeCapture(),
        }),
      },
      { rendererRoot: '/app/out/renderer' },
    );
  }

  it('dispatches every social channel through the router with contract validation', async () => {
    const router = createRouter();

    await expect(
      router.invoke('social.startCapture', FILE_EVENT, START_INPUT),
    ).resolves.toMatchObject({ id: 'run-1' });
    await expect(
      router.invoke('social.startSession', FILE_EVENT, {
        platform: 'pinterest',
        query: 'ceramic mug',
        subject: { type: 'keyword', id: 'keyword-1' },
      }),
    ).resolves.toEqual({ requestId: 'session-request-1' });
    await expect(
      router.invoke('social.cancelCapture', FILE_EVENT, { runId: 'run-1' }),
    ).resolves.toMatchObject({ id: 'run-1' });
    await expect(
      router.invoke('social.getCapture', FILE_EVENT, { runId: 'run-1' }),
    ).resolves.toMatchObject({ run: { id: 'run-1' } });
    await expect(router.invoke('social.listCaptures', FILE_EVENT, {})).resolves.toMatchObject({
      runs: [{ id: 'run-1' }],
    });
    await expect(
      router.invoke('social.listPosts', FILE_EVENT, { platform: 'tiktok' }),
    ).resolves.toMatchObject({ total: 1 });
    await expect(
      router.invoke('social.listComments', FILE_EVENT, { postId: 'post-1' }),
    ).resolves.toMatchObject({ comments: [{ id: 'comment-1' }] });
  });

  it('rejects an invalid start payload before the handler runs', async () => {
    const router = createRouter();
    await expect(
      router.invoke('social.startCapture', FILE_EVENT, {
        ...START_INPUT,
        maxItems: 101,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('reports an unwired social service as NOT_IMPLEMENTED on every channel', async () => {
    const router = createIpcRouter({}, { rendererRoot: '/app/out/renderer' });
    const calls: Array<[string, unknown]> = [
      ['social.startCapture', START_INPUT],
      [
        'social.startSession',
        {
          platform: 'pinterest',
          query: 'ceramic mug',
          subject: { type: 'keyword', id: 'keyword-1' },
        },
      ],
      ['social.cancelCapture', { runId: 'run-1' }],
      ['social.getCapture', { runId: 'run-1' }],
      ['social.listCaptures', {}],
      ['social.listPosts', {}],
      ['social.listComments', { postId: 'post-1' }],
    ];

    for (const [channel, input] of calls) {
      await expect(router.invoke(channel, FILE_EVENT, input)).rejects.toMatchObject({
        code: 'NOT_IMPLEMENTED',
      });
    }
  });
});
