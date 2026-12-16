import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type AuthState,
  type SocialCaptureComment,
  type SocialCaptureRecord,
} from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SocialCaptureQueue } from '../../../messaging/social-capture.ts';
import { createSocialAdapterRegistry } from './adapters/registry.ts';
import type {
  SocialNormalizationResult,
  SocialNormalizeInput,
  SocialPlatformAdapter,
} from './adapters/types.ts';
import type { SocialHookObservation } from '../../host/social/bridge.ts';
import { createPageNormalizer, type SocialCaptureEnqueuePort } from './normalizer.ts';

const PAGE_URL = new URL('https://www.reddit.com/r/mugs/');
const RESPONSE_URL = new URL('https://www.reddit.com/api/comments?post=post-1');
const CAPTURED_AT = '2026-12-12T10:00:00.000Z';
const NOW = '2026-12-13T00:00:00.000Z';

function post(overrides: Partial<SocialCaptureRecord> = {}): SocialCaptureRecord {
  return {
    schemaVersion: 1,
    captureId: 'capture-post-1',
    platform: 'reddit',
    externalId: 'post-1',
    kind: 'post',
    url: 'https://www.reddit.com/r/mugs/comments/post-1/demo/',
    title: 'My travel mug leaks',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: PAGE_URL.href,
      capturedAt: CAPTURED_AT,
    },
    ...overrides,
  };
}

function comment(overrides: Partial<SocialCaptureComment> = {}): SocialCaptureComment {
  return {
    schemaVersion: 1,
    captureId: 'capture-comment-1',
    platform: 'reddit',
    postExternalId: 'post-1',
    externalId: 'comment-1',
    text: 'The lid leaks after a week.',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: PAGE_URL.href,
      capturedAt: CAPTURED_AT,
    },
    ...overrides,
  };
}

function adapterWith(
  normalize: SocialPlatformAdapter['normalize'],
  overrides: Partial<SocialPlatformAdapter> = {},
): SocialPlatformAdapter {
  return {
    platform: 'reddit',
    version: 'fixture-v1',
    capabilities: { search: true, detail: true, comments: true },
    matchesPage: () => 'detail',
    buildSearchUrl: () => undefined,
    matchesResponse: (url) => url.pathname === '/api/comments',
    normalize,
    ...overrides,
  };
}

function normalizeReturning(result: SocialNormalizationResult) {
  return vi.fn<(input: SocialNormalizeInput) => SocialNormalizationResult>(() => result);
}

function emptyNormalize() {
  return normalizeReturning({ posts: [], comments: [], warnings: [] });
}

class RecordingQueue implements SocialCaptureEnqueuePort {
  readonly posts: unknown[] = [];
  readonly comments: unknown[] = [];
  failPosts = false;
  failComments = false;
  reportDuplicate = false;

  async enqueue(record: unknown): Promise<{ accepted: boolean }> {
    this.posts.push(record);
    if (this.failPosts) {
      throw new Error('queue unavailable');
    }
    return { accepted: !this.reportDuplicate };
  }

  async enqueueComment(value: unknown): Promise<{ accepted: boolean }> {
    this.comments.push(value);
    if (this.failComments) {
      throw new Error('queue unavailable');
    }
    return { accepted: !this.reportDuplicate };
  }
}

function setup(
  overrides: {
    adapter?: SocialPlatformAdapter;
    queue?: SocialCaptureEnqueuePort;
    pageUrl?: URL;
    now?: () => string;
    authState?: AuthState;
  } = {},
) {
  const adapter = overrides.adapter ?? adapterWith(emptyNormalize());
  const queue = overrides.queue ?? new RecordingQueue();
  const normalizer = createPageNormalizer({
    registry: createSocialAdapterRegistry([adapter]),
    queue,
    pageUrl: overrides.pageUrl ?? PAGE_URL,
    ...(overrides.now === undefined ? {} : { now: overrides.now }),
    ...(overrides.authState === undefined ? {} : { authState: overrides.authState }),
  });
  return { adapter, queue, normalizer };
}

function message(overrides: Partial<SocialHookObservation> = {}): SocialHookObservation {
  return {
    url: RESPONSE_URL,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: { items: [] },
    capturedAt: CAPTURED_AT,
    source: 'network',
    ...overrides,
  };
}

function withoutStatus(observation: SocialHookObservation): SocialHookObservation {
  const value: Partial<SocialHookObservation> = observation;
  delete value.status;
  return value as SocialHookObservation;
}

describe('createPageNormalizer acceptance', () => {
  it('uses the live page URL for SPA navigation instead of the document_start URL', async () => {
    const normalize = normalizeReturning({ posts: [post()], comments: [], warnings: [] });
    const adapter = adapterWith(normalize);
    const live = new URL('https://www.reddit.com/r/cups/');
    const normalizer = createPageNormalizer({
      registry: createSocialAdapterRegistry([adapter]),
      queue: new RecordingQueue(),
      pageUrl: PAGE_URL,
      getPageUrl: () => live,
    });

    await normalizer.accept(message());

    expect(normalize).toHaveBeenCalledWith(expect.objectContaining({ pageUrl: live }));
  });

  it('falls back to the document_start URL when the live getter throws', async () => {
    const normalize = normalizeReturning({ posts: [post()], comments: [], warnings: [] });
    const normalizer = createPageNormalizer({
      registry: createSocialAdapterRegistry([adapterWith(normalize)]),
      queue: new RecordingQueue(),
      pageUrl: PAGE_URL,
      getPageUrl: () => {
        throw new Error('gone');
      },
    });

    await normalizer.accept(message());

    expect(normalize).toHaveBeenCalledWith(expect.objectContaining({ pageUrl: PAGE_URL }));
  });

  it('accepts an embedded snapshot without a network endpoint match', async () => {
    const normalize = normalizeReturning({ posts: [post()], comments: [], warnings: [] });
    const adapter = adapterWith(normalize);
    const queue = new RecordingQueue();
    const { normalizer } = setup({ adapter, queue });

    const result = await normalizer.accept(
      message({
        source: 'embedded',
        url: PAGE_URL,
        body: { embedded: true },
      }),
    );

    expect(result.posts).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(normalize).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'embedded', body: { embedded: true } }),
    );
  });

  it('does not let a snapshot bypass the platform host check', async () => {
    const queue = new RecordingQueue();
    const { normalizer } = setup({
      adapter: adapterWith(normalizeReturning({ posts: [], comments: [], warnings: [] })),
      queue,
    });
    const result = await normalizer.accept(
      message({ source: 'embedded', url: new URL('https://example.test/api') }),
    );
    expect(result.posts).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/does not match the "reddit" adapter/);
  });

  it('enqueues valid posts and comments and surfaces adapter warnings', async () => {
    const normalize = normalizeReturning({
      posts: [post()],
      comments: [comment()],
      warnings: ['fixture shape changed'],
    });
    const queue = new RecordingQueue();
    const { normalizer } = setup({ adapter: adapterWith(normalize), queue });

    const result = await normalizer.accept(message());

    expect(result).toEqual({
      posts: 1,
      comments: 1,
      warnings: ['fixture shape changed'],
    });
    expect(normalize).toHaveBeenCalledTimes(1);
    const input = normalize.mock.calls[0]?.[0];
    expect(input?.url).toBe(RESPONSE_URL);
    expect(input?.pageUrl).toBe(PAGE_URL);
    expect(input?.capturedAt).toBe(CAPTURED_AT);
    expect(input?.body).toEqual({ items: [] });
    expect(input).not.toHaveProperty('authState');

    expect(queue.posts).toHaveLength(1);
    expect(queue.comments).toHaveLength(1);
    expect(SocialCaptureRecordSchema.safeParse(queue.posts[0]).success).toBe(true);
    expect(SocialCaptureCommentSchema.safeParse(queue.comments[0]).success).toBe(true);
  });

  it('forwards a configured auth state to the adapter', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({
      adapter: adapterWith(normalize),
      authState: 'anonymous',
    });

    await normalizer.accept(message());

    expect(normalize.mock.calls[0]?.[0]?.authState).toBe('anonymous');
  });

  it('passes a Reddit HTML partial string body to the adapter unchanged', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({
      adapter: adapterWith(normalize, { matchesResponse: () => true }),
    });
    const html = '<div data-testid="search-post-with-content-preview"></div>';

    const result = await normalizer.accept(
      message({
        url: new URL('https://www.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts'),
        contentType: 'text/vnd.reddit.partial+html; charset=utf-8',
        body: html,
      }),
    );

    expect(result).toEqual({ posts: 0, comments: 0, warnings: [] });
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(normalize.mock.calls[0]?.[0]?.body).toBe(html);
  });

  it('accepts a response from another subdomain of the page platform', async () => {
    const normalize = normalizeReturning({
      posts: [post()],
      comments: [],
      warnings: [],
    });
    const { normalizer } = setup({ adapter: adapterWith(normalize) });

    const result = await normalizer.accept(
      message({ url: new URL('https://old.reddit.com/api/comments?post=post-1') }),
    );

    expect(result.posts).toBe(1);
  });

  it('enqueues through the real social capture queue', async () => {
    const queue = new SocialCaptureQueue({
      now: () => CAPTURED_AT,
      createBatchId: () => 'batch-1',
    });
    const normalize = normalizeReturning({
      posts: [post()],
      comments: [comment()],
      warnings: [],
    });
    const { normalizer } = setup({ adapter: adapterWith(normalize), queue });

    const result = await normalizer.accept(message());
    const payload = await queue.drainPayload({ mode: 'task', taskId: 'task-1' });

    expect(result).toMatchObject({ posts: 1, comments: 1 });
    expect(payload?.records.map((record) => record.externalId)).toEqual(['post-1']);
    expect(payload?.comments?.map((value) => value.externalId)).toEqual(['comment-1']);
  });

  it('does not count a row the queue reports as already pending', async () => {
    const queue = new RecordingQueue();
    queue.reportDuplicate = true;
    const { normalizer } = setup({
      adapter: adapterWith(
        normalizeReturning({ posts: [post()], comments: [comment()], warnings: [] }),
      ),
      queue,
    });

    const result = await normalizer.accept(message());

    expect(result).toMatchObject({ posts: 0, comments: 0 });
    expect(queue.posts).toHaveLength(1);
    expect(queue.comments).toHaveLength(1);
  });
});

describe('createPageNormalizer dedupe', () => {
  it('dedupes across responses by platform + externalId', async () => {
    const queue = new RecordingQueue();
    const normalize = normalizeReturning({
      posts: [post()],
      comments: [comment()],
      warnings: ['kept'],
    });
    const { normalizer } = setup({ adapter: adapterWith(normalize), queue });

    const first = await normalizer.accept(message());
    const second = await normalizer.accept(message({ body: { items: ['next page'] } }));

    expect(first).toMatchObject({ posts: 1, comments: 1 });
    expect(second).toEqual({ posts: 0, comments: 0, warnings: ['kept'] });
    expect(queue.posts).toHaveLength(1);
    expect(queue.comments).toHaveLength(1);
  });

  it('dedupes duplicates inside one adapter result', async () => {
    const queue = new RecordingQueue();
    const { normalizer } = setup({
      adapter: adapterWith(
        normalizeReturning({
          posts: [post(), post({ captureId: 'capture-post-2', title: 'Copy' })],
          comments: [comment(), comment({ captureId: 'capture-comment-2' })],
          warnings: [],
        }),
      ),
      queue,
    });

    const result = await normalizer.accept(message());

    expect(result).toMatchObject({ posts: 1, comments: 1 });
    expect(queue.posts).toHaveLength(1);
    expect(queue.comments).toHaveLength(1);
  });
});

describe('createPageNormalizer status guard', () => {
  it.each([403, 429, 500])('skips a %i response without consulting the adapter', async (status) => {
    const normalize = emptyNormalize();
    const matchesResponse = vi.fn(() => true);
    const queue = new RecordingQueue();
    const { normalizer } = setup({
      adapter: adapterWith(normalize, { matchesResponse }),
      queue,
    });

    const result = await normalizer.accept(message({ status }));

    expect(result).toEqual({
      posts: 0,
      comments: 0,
      warnings: [`HTTP ${status} response skipped for www.reddit.com/api/comments.`],
    });
    expect(matchesResponse).not.toHaveBeenCalled();
    expect(normalize).not.toHaveBeenCalled();
    expect(queue.posts).toHaveLength(0);
    expect(queue.comments).toHaveLength(0);
  });

  it('normalizes a 2xx response and forwards its status to the adapter', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({ adapter: adapterWith(normalize) });

    const result = await normalizer.accept(message({ status: 200 }));

    expect(result).toEqual({ posts: 0, comments: 0, warnings: [] });
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(normalize.mock.calls[0]?.[0]?.status).toBe(200);
  });

  it('keeps normalizing when the status is missing', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({ adapter: adapterWith(normalize) });

    const result = await normalizer.accept(withoutStatus(message()));

    expect(result).toEqual({ posts: 0, comments: 0, warnings: [] });
    expect(normalize).toHaveBeenCalledTimes(1);
    expect(normalize.mock.calls[0]?.[0]).not.toHaveProperty('status');
  });

  it.each([600, 403.5, Number.NaN])(
    'neither fails on nor forwards the invalid status %s',
    async (status) => {
      const normalize = emptyNormalize();
      const { normalizer } = setup({ adapter: adapterWith(normalize) });

      const result = await normalizer.accept(message({ status }));

      expect(result).toEqual({ posts: 0, comments: 0, warnings: [] });
      expect(normalize).toHaveBeenCalledTimes(1);
      expect(normalize.mock.calls[0]?.[0]).not.toHaveProperty('status');
    },
  );

  it('never includes the query string in the status warning', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({ adapter: adapterWith(normalize) });

    const result = await normalizer.accept(
      message({
        status: 403,
        url: new URL('https://www.reddit.com/api/comments?post=post-1&query=mug#thread'),
      }),
    );

    expect(result.warnings).toHaveLength(1);
    const warning = result.warnings[0] ?? '';
    expect(warning).toBe('HTTP 403 response skipped for www.reddit.com/api/comments.');
    expect(warning).not.toContain('post=post-1');
    expect(warning).not.toContain('?');
    expect(warning).not.toContain('#');
  });
});

describe('createPageNormalizer rejection', () => {
  it.each([
    ['another platform host', 'https://www.youtube.com/api/comments'],
    ['a lookalike host', 'https://reddit.com.evil.test/api/comments'],
    ['an unregistered host', 'https://example.test/api/comments'],
  ])('rejects a response URL on %s', async (_label, url) => {
    const normalize = emptyNormalize();
    const queue = new RecordingQueue();
    const { normalizer } = setup({ adapter: adapterWith(normalize), queue });

    const result = await normalizer.accept(message({ url: new URL(url) }));

    expect(result.posts).toBe(0);
    expect(result.comments).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/does not match the "reddit" adapter/u);
    expect(normalize).not.toHaveBeenCalled();
    expect(queue.posts).toHaveLength(0);
  });

  it('rejects an unknown page host without calling the adapter', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({
      adapter: adapterWith(normalize),
      pageUrl: new URL('https://www.youtube.com/results?search_query=mug'),
    });

    const result = await normalizer.accept(message());

    expect(result).toEqual({
      posts: 0,
      comments: 0,
      warnings: ['No social adapter is registered for the page host "www.youtube.com".'],
    });
    expect(normalize).not.toHaveBeenCalled();
  });

  it('ignores a response the adapter does not match', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({
      adapter: adapterWith(normalize, { matchesResponse: () => false }),
    });

    const result = await normalizer.accept(message());

    expect(result).toEqual({
      posts: 0,
      comments: 0,
      warnings: ['No "reddit" response rule matched the observed endpoint.'],
    });
    expect(normalize).not.toHaveBeenCalled();
  });

  it('turns a throwing response matcher into a warning', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({
      adapter: adapterWith(normalize, {
        matchesResponse: () => {
          throw new Error('broken allowlist');
        },
      }),
    });

    const result = await normalizer.accept(message());

    expect(result.posts).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/response check failed: broken allowlist/u);
    expect(normalize).not.toHaveBeenCalled();
  });

  it('warns with zero counts for an unknown normalization shape', async () => {
    const normalize = vi.fn(() => ({
      posts: [post()],
    })) as unknown as SocialPlatformAdapter['normalize'];
    const queue = new RecordingQueue();
    const { normalizer } = setup({ adapter: adapterWith(normalize), queue });

    const result = await normalizer.accept(message());

    expect(result).toEqual({
      posts: 0,
      comments: 0,
      warnings: ['Adapter "reddit" returned an unknown normalization shape.'],
    });
    expect(queue.posts).toHaveLength(0);
    expect(queue.comments).toHaveLength(0);
  });

  it('warns with zero counts when the adapter throws', async () => {
    const normalize = vi.fn(() => {
      throw new Error('fixture exploded');
    }) as unknown as SocialPlatformAdapter['normalize'];
    const queue = new RecordingQueue();
    const { normalizer } = setup({ adapter: adapterWith(normalize), queue });

    const result = await normalizer.accept(message());

    expect(result.posts).toBe(0);
    expect(result.comments).toBe(0);
    expect(result.warnings.join(' ')).toMatch(/normalize failed: fixture exploded/u);
    expect(queue.posts).toHaveLength(0);
  });

  it('never enqueues invalid or foreign-platform rows', async () => {
    const invalidPost = { ...post(), kind: 'reaction' } as unknown as SocialCaptureRecord;
    const foreignPost = post({ platform: 'youtube', externalId: 'video-1' });
    const invalidComment = { ...comment(), text: '' } as unknown as SocialCaptureComment;
    const foreignComment = comment({ platform: 'youtube', externalId: 'comment-2' });
    const queue = new RecordingQueue();
    const { normalizer } = setup({
      adapter: adapterWith(
        normalizeReturning({
          posts: [post(), invalidPost, foreignPost],
          comments: [comment(), invalidComment, foreignComment],
          warnings: [],
        }),
      ),
      queue,
    });

    const result = await normalizer.accept(message());

    expect(result).toMatchObject({ posts: 1, comments: 1 });
    expect(result.warnings).toHaveLength(4);
    expect(result.warnings.join(' ')).toMatch(/invalid reddit post/u);
    expect(result.warnings.join(' ')).toMatch(/Dropped a "youtube" post/u);
    expect(result.warnings.join(' ')).toMatch(/invalid reddit comment/u);
    expect(result.warnings.join(' ')).toMatch(/Dropped a "youtube" comment/u);

    expect(queue.posts).toHaveLength(1);
    expect(queue.comments).toHaveLength(1);
    expect(SocialCaptureRecordSchema.parse(queue.posts[0])).toMatchObject({
      platform: 'reddit',
      externalId: 'post-1',
    });
    expect(SocialCaptureCommentSchema.parse(queue.comments[0])).toMatchObject({
      platform: 'reddit',
      externalId: 'comment-1',
    });
  });

  it('does not mark a row as seen when the queue fails, so a retry can enqueue it', async () => {
    const queue = new RecordingQueue();
    queue.failPosts = true;
    const { normalizer } = setup({
      adapter: adapterWith(
        normalizeReturning({ posts: [post()], comments: [comment()], warnings: [] }),
      ),
      queue,
    });

    const failed = await normalizer.accept(message());
    queue.failPosts = false;
    const retried = await normalizer.accept(message());

    expect(failed.posts).toBe(0);
    expect(failed.comments).toBe(1);
    expect(failed.warnings.join(' ')).toMatch(/Failed to enqueue post "post-1"/u);
    expect(retried.posts).toBe(1);
    expect(retried.comments).toBe(0);
  });

  it('uses the configured clock for an invalid capturedAt', async () => {
    const normalize = emptyNormalize();
    const { normalizer } = setup({
      adapter: adapterWith(normalize),
      now: () => NOW,
    });

    const result = await normalizer.accept(message({ capturedAt: 'not-a-date' }));

    expect(normalize.mock.calls[0]?.[0]?.capturedAt).toBe(NOW);
    expect(result.warnings).toContain(
      'Hook message carried an invalid capturedAt; used the current time.',
    );
  });

  it('never throws when accept receives a malformed message', async () => {
    const { normalizer } = setup();

    const result = await normalizer.accept({
      capturedAt: CAPTURED_AT,
    } as unknown as SocialHookObservation);

    expect(result.posts).toBe(0);
    expect(result.comments).toBe(0);
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});
