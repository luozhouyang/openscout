import type {
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialPost,
} from '@product-scout/contracts';
import {
  EvidenceRepository,
  ListingRepository,
  SocialAuthorRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostListingRepository,
  SocialPostRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import { createCoreContainer } from '../container.ts';
import {
  createSocialProductLinkResolver,
  type SocialProductLinkResolver,
} from './social-product-link-resolver.ts';
import {
  SocialIngestService,
  type SocialIngestBatchInput,
  type SocialIngestServiceOptions,
} from './social-ingest-service.ts';

const NOW = '2026-12-12T12:00:00.000Z';
const openDatabases: DatabaseHandle[] = [];

function testDatabase(): DatabaseHandle {
  const database = createTestDatabase();
  openDatabases.push(database);
  return database;
}

afterEach(() => {
  for (const database of openDatabases.splice(0)) {
    database.close();
  }
});

function createService(
  database: DatabaseHandle,
  options: Partial<Pick<SocialIngestServiceOptions, 'productLinkResolver'>> = {},
): SocialIngestService {
  return new SocialIngestService({
    database,
    now: () => new Date(NOW),
    ...options,
  });
}

type CountableTable =
  | 'social_posts'
  | 'social_post_metrics'
  | 'social_post_listings'
  | 'social_comments'
  | 'evidence'
  | 'social_signals';

function countRows(database: DatabaseHandle, table: CountableTable): number {
  const row = database.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
    count: number;
  };
  return row.count;
}

function minimalPost(overrides: Partial<SocialPost> = {}): SocialPost {
  return {
    id: 'social-post-test',
    platform: 'tiktok',
    externalId: 'demo-1',
    kind: 'short',
    url: 'https://www.tiktok.com/@demo/video/demo-1',
    hashtags: [],
    mentions: [],
    media: [],
    productLinks: [],
    engagement: { viewCount: 100, likeCount: 10 },
    provenance: {
      accessMethod: 'user-assisted',
      providerId: 'chrome-extension',
      sourceUrl: 'https://www.tiktok.com/@demo/video/demo-1',
      collectedAt: NOW,
    },
    qualityFlags: [],
    attributes: {},
    ...overrides,
  };
}

const redditPost: SocialCaptureRecord = {
  schemaVersion: 1,
  captureId: 'capture-reddit-1',
  platform: 'reddit',
  externalId: 'r-1',
  kind: 'post',
  url: 'https://www.reddit.com/r/ceramics/comments/r-1/stoneware-mug/',
  title: 'Stoneware mug',
  text: 'A demo post about a wheel-thrown stoneware mug.',
  publishedAt: '2026-12-11T10:00:00.000Z',
  metrics: { likeCount: 12, commentCount: 3 },
  provenance: {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: 'https://www.reddit.com/r/ceramics/comments/r-1/stoneware-mug/',
    capturedAt: NOW,
  },
};

const redditComment: SocialCaptureComment = {
  schemaVersion: 1,
  captureId: 'capture-comment-1',
  platform: 'reddit',
  postExternalId: 'r-1',
  externalId: 'comment-1',
  text: 'That glaze is beautiful.',
  publishedAt: '2026-12-11T11:00:00.000Z',
  provenance: {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: 'https://www.reddit.com/r/ceramics/comments/r-1/stoneware-mug/',
    capturedAt: NOW,
  },
};

const batchInput: SocialIngestBatchInput = {
  runId: 'run-1',
  batchId: 'batch-1',
  platform: 'reddit',
  capturedAt: NOW,
  records: [redditPost],
};

function seedEtsyListing(database: DatabaseHandle, externalId = '123') {
  return new ListingRepository(database.db).upsert({
    id: `listing-etsy-${externalId}`,
    platformId: 'etsy',
    externalId,
    url: `https://www.etsy.com/listing/${externalId}`,
    title: 'Ceramic Mug',
    firstSeenAt: NOW,
    lastSeenAt: NOW,
  });
}

function createListingResolver(database: DatabaseHandle): SocialProductLinkResolver {
  return createSocialProductLinkResolver({
    listings: new ListingRepository(database.db),
  });
}

describe('SocialIngestService.ingestBatch', () => {
  it('appends a post batch and its metric/evidence rows', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const metrics = new SocialMetricRepository(database.db);

    const result = await service.ingestBatch({
      runId: 'run-1',
      batchId: 'batch-1',
      platform: 'reddit',
      capturedAt: NOW,
      records: [redditPost],
    });

    expect(result.postCount).toBe(1);
    expect(result.importedCount).toBe(1);
    expect(result.errorCount).toBe(0);
    const post = posts.findByPlatformExternalId('reddit', 'r-1');
    expect(post?.evidenceId).toBe(result.evidenceByPostId[post?.id ?? '']);
    expect(metrics.listForPost(post?.id ?? '')).toHaveLength(1);
  });

  it('upserts enriched author profiles from post and comment authors', async () => {
    const database = testDatabase();
    const service = createService(database);
    const authors = new SocialAuthorRepository(database.db);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    const postAuthor = {
      externalId: 'author-post',
      handle: 'mug.maker',
      displayName: 'Mug Maker',
      avatarUrl: 'https://cdn.example.com/mug-maker.jpg',
      bio: 'Hand-thrown stoneware and speckled glazes.',
      profileUrl: 'https://www.reddit.com/user/mug.maker',
      followerCount: 12_400,
      followingCount: 87,
      postCount: 214,
      isVerified: true,
      joinedAt: '2020-05-01T00:00:00.000Z',
    };
    const commentAuthor = {
      externalId: 'author-comment',
      handle: 'glaze.fan',
      displayName: 'Glaze Fan',
      avatarUrl: 'https://cdn.example.com/glaze-fan.jpg',
      followerCount: 310,
    };

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, author: postAuthor }],
      comments: [{ ...redditComment, author: commentAuthor }],
    });

    expect(result.postCount).toBe(1);
    expect(result.commentCount).toBe(1);
    expect(authors.list()).toHaveLength(2);
    expect(authors.findByPlatformExternalId('reddit', 'author-post')).toMatchObject({
      ...postAuthor,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    expect(authors.findByPlatformExternalId('reddit', 'author-comment')).toMatchObject({
      ...commentAuthor,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    // The flat author columns stay populated for query compatibility.
    const storedPost = posts.findByPlatformExternalId('reddit', 'r-1');
    expect(storedPost).toMatchObject({
      authorExternalId: 'author-post',
      authorHandle: 'mug.maker',
      authorDisplayName: 'Mug Maker',
      authorFollowerCount: 12_400,
    });
    const storedComment = comments.listByRun('run-1')[0];
    expect(storedComment).toMatchObject({
      authorExternalId: 'author-comment',
      authorHandle: 'glaze.fan',
      authorDisplayName: 'Glaze Fan',
    });
  });

  it('dedupes authors across a batch and merges their profile fields', async () => {
    const database = testDatabase();
    const service = createService(database);
    const authors = new SocialAuthorRepository(database.db);

    const result = await service.ingestBatch({
      ...batchInput,
      records: [
        {
          ...redditPost,
          author: {
            externalId: 'shared-author',
            handle: 'shared',
            avatarUrl: 'https://cdn.example.com/shared.jpg',
          },
        },
      ],
      comments: [
        {
          ...redditComment,
          author: {
            externalId: 'shared-author',
            displayName: 'Shared Author',
            bio: 'A bio only the comment carries.',
            followerCount: 99,
          },
        },
      ],
    });

    expect(result.postCount).toBe(1);
    expect(result.commentCount).toBe(1);
    expect(authors.list()).toHaveLength(1);
    expect(authors.findByPlatformExternalId('reddit', 'shared-author')).toMatchObject({
      externalId: 'shared-author',
      handle: 'shared',
      displayName: 'Shared Author',
      avatarUrl: 'https://cdn.example.com/shared.jpg',
      bio: 'A bio only the comment carries.',
      followerCount: 99,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
  });

  it('replays without duplicating an author and advances only lastSeenAt', async () => {
    const database = testDatabase();
    const service = createService(database);
    const authors = new SocialAuthorRepository(database.db);
    const richPost = {
      ...redditPost,
      author: {
        externalId: 'author-replay',
        handle: 'replay',
        displayName: 'Replay Author',
        bio: 'Stable profile',
      },
    };

    await service.ingestBatch({ ...batchInput, records: [richPost] });
    const first = authors.findByPlatformExternalId('reddit', 'author-replay');
    expect(first).toBeDefined();

    const later = '2026-12-12T13:00:00.000Z';
    const replay = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-replay',
      capturedAt: later,
      records: [
        {
          ...richPost,
          provenance: { ...richPost.provenance, capturedAt: later },
        },
      ],
    });

    expect(replay.importedCount).toBe(0);
    expect(replay.updatedCount).toBe(1);
    expect(authors.list()).toHaveLength(1);
    expect(authors.findByPlatformExternalId('reddit', 'author-replay')).toMatchObject({
      id: first?.id,
      externalId: 'author-replay',
      handle: 'replay',
      displayName: 'Replay Author',
      bio: 'Stable profile',
      firstSeenAt: NOW,
      lastSeenAt: later,
    });
  });

  it('does not erase a stored profile when a later capture omits its fields', async () => {
    const database = testDatabase();
    const service = createService(database);
    const authors = new SocialAuthorRepository(database.db);

    const richPost = {
      ...redditPost,
      author: {
        externalId: 'author-partial',
        handle: 'partial',
        displayName: 'Full Profile',
        avatarUrl: 'https://cdn.example.com/full.jpg',
        bio: 'Full bio',
        profileUrl: 'https://www.reddit.com/user/partial',
        followerCount: 500,
        followingCount: 40,
        postCount: 12,
        isVerified: true,
        joinedAt: '2019-03-04T00:00:00.000Z',
      },
    };
    await service.ingestBatch({ ...batchInput, records: [richPost] });

    const later = '2026-12-12T13:00:00.000Z';
    await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-partial',
      capturedAt: later,
      records: [
        {
          ...richPost,
          provenance: { ...richPost.provenance, capturedAt: later },
          author: { externalId: 'author-partial', followerCount: 650 },
        },
      ],
    });

    expect(authors.findByPlatformExternalId('reddit', 'author-partial')).toMatchObject({
      handle: 'partial',
      displayName: 'Full Profile',
      avatarUrl: 'https://cdn.example.com/full.jpg',
      bio: 'Full bio',
      profileUrl: 'https://www.reddit.com/user/partial',
      followerCount: 650,
      followingCount: 40,
      postCount: 12,
      isVerified: true,
      joinedAt: '2019-03-04T00:00:00.000Z',
      firstSeenAt: NOW,
      lastSeenAt: later,
    });
  });

  it('does not create or finalize a run', async () => {
    const database = testDatabase();
    const service = createService(database);

    await service.ingestBatch(batchInput);

    expect(new SocialIngestRunRepository(database.db).list()).toHaveLength(0);
  });

  it('reports skipped on replay and never duplicates evidence', async () => {
    const database = testDatabase();
    const service = createService(database);

    await service.ingestBatch(batchInput);
    const evidenceAfterFirst = countRows(database, 'evidence');

    const replay = await service.ingestBatch(batchInput);

    expect(replay.importedCount).toBe(0);
    expect(replay.updatedCount).toBe(0);
    expect(replay.skippedCount).toBe(1);
    expect(countRows(database, 'evidence')).toBe(evidenceAfterFirst);
  });

  it('counts a later observation with new metrics as updated', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const metrics = new SocialMetricRepository(database.db);
    const observedAt = '2026-12-12T13:00:00.000Z';

    await service.ingestBatch(batchInput);
    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    const result = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-2',
      capturedAt: observedAt,
      records: [
        {
          ...redditPost,
          provenance: { ...redditPost.provenance, capturedAt: observedAt },
          metrics: { likeCount: 99 },
        },
      ],
    });

    expect(result.importedCount).toBe(0);
    expect(result.updatedCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(metrics.listForPost(postId)).toHaveLength(2);
  });

  it('reports invalid records without aborting the valid ones', async () => {
    const database = testDatabase();
    const service = createService(database);

    const result = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-invalid',
      records: [{ schemaVersion: 1 } as unknown as SocialCaptureRecord, redditPost],
    });

    expect(result.postCount).toBe(1);
    expect(result.importedCount).toBe(1);
    expect(result.errorCount).toBe(1);
    expect(result.errors[0]?.code).toBe('INVALID_RECORD');
    expect(result.warnings.some((warning) => warning.includes('skipped'))).toBe(true);
  });

  it('upserts a repeated post once but records every observation', async () => {
    const database = testDatabase();
    const service = createService(database);
    const observedAt = '2026-12-12T13:00:00.000Z';

    const result = await service.ingestBatch({
      ...batchInput,
      records: [
        redditPost,
        {
          ...redditPost,
          provenance: { ...redditPost.provenance, capturedAt: observedAt },
          metrics: { likeCount: 20 },
        },
      ],
    });

    expect(result.postCount).toBe(1);
    expect(result.postIds).toHaveLength(1);
    expect(result.importedCount).toBe(1);
    expect(countRows(database, 'social_posts')).toBe(1);
    expect(countRows(database, 'social_post_metrics')).toBe(2);
    // Every observation contributes title/text/url/publishedAt/metrics evidence.
    expect(countRows(database, 'evidence')).toBe(10);
    const post = new SocialPostRepository(database.db).findByPlatformExternalId('reddit', 'r-1');
    expect(post?.evidenceId).toBe(result.evidenceByPostId[post?.id ?? '']);
  });

  it('merges duplicate post copies and keeps their links and seen window', async () => {
    const database = testDatabase();
    const listing = seedEtsyListing(database);
    const postListings = new SocialPostListingRepository(database.db);
    const service = createService(database, {
      productLinkResolver: createListingResolver(database),
    });
    const earlier = '2026-12-12T11:00:00.000Z';
    const later = '2026-12-12T13:00:00.000Z';
    const productLink = 'https://www.etsy.com/listing/123/ceramic-mug';

    const result = await service.ingestBatch({
      ...batchInput,
      records: [
        {
          ...redditPost,
          provenance: { ...redditPost.provenance, capturedAt: earlier },
          productLinks: [productLink],
        },
        {
          ...redditPost,
          provenance: { ...redditPost.provenance, capturedAt: later },
          metrics: { likeCount: 20 },
        },
      ],
    });

    expect(result.postCount).toBe(1);
    expect(result.importedCount).toBe(1);
    expect(countRows(database, 'social_posts')).toBe(1);
    const post = new SocialPostRepository(database.db).findByPlatformExternalId('reddit', 'r-1');
    expect(post?.firstSeenAt).toBe(earlier);
    expect(post?.lastSeenAt).toBe(later);
    expect(post?.attributes.productLinks).toEqual([productLink]);
    expect(result.linksInserted).toBe(1);
    expect(postListings.listByListing(listing.id)).toHaveLength(1);
  });

  it('keeps the earliest observation as firstSeenAt regardless of record order', async () => {
    const database = testDatabase();
    const service = createService(database);
    const earlier = '2026-12-12T11:00:00.000Z';
    const later = '2026-12-12T13:00:00.000Z';

    const result = await service.ingestBatch({
      ...batchInput,
      records: [
        {
          ...redditPost,
          provenance: { ...redditPost.provenance, capturedAt: later },
          metrics: { likeCount: 20 },
        },
        {
          ...redditPost,
          provenance: { ...redditPost.provenance, capturedAt: earlier },
        },
      ],
    });

    expect(result.postCount).toBe(1);
    expect(result.importedCount).toBe(1);
    const post = new SocialPostRepository(database.db).findByPlatformExternalId('reddit', 'r-1');
    expect(post?.firstSeenAt).toBe(earlier);
    expect(post?.lastSeenAt).toBe(later);
  });

  it('uses the stored post id for metric and comment foreign keys', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);
    const metrics = new SocialMetricRepository(database.db);

    posts.upsert({
      id: 'legacy-post',
      platform: 'reddit',
      externalId: 'r-1',
      kind: 'post',
      url: redditPost.url,
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });

    const result = await service.ingestBatch({ ...batchInput, comments: [redditComment] });

    expect(result.postIds).toEqual(['legacy-post']);
    expect(result.evidenceByPostId['legacy-post']).toMatch(/^evidence-social-/);
    expect(metrics.listForPost('legacy-post')).toHaveLength(1);
    expect(comments.listByPost('legacy-post')).toHaveLength(1);
    expect(posts.findByPlatformExternalId('reddit', 'r-1')?.id).toBe('legacy-post');
  });

  it('rejects a record from another platform without writing it', async () => {
    const database = testDatabase();
    const service = createService(database);

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, platform: 'x' }],
    });

    expect(result.postCount).toBe(0);
    expect(result.errorCount).toBe(1);
    expect(result.errors[0]?.code).toBe('PLATFORM_MISMATCH');
    expect(
      result.warnings.some((warning) => warning.includes('does not match batch platform')),
    ).toBe(true);
    expect(countRows(database, 'social_posts')).toBe(0);
  });

  it('rejects a comment from another platform without writing it', async () => {
    const database = testDatabase();
    const service = createService(database);

    const result = await service.ingestBatch({
      ...batchInput,
      comments: [{ ...redditComment, platform: 'x' }],
    });

    expect(result.commentCount).toBe(0);
    expect(result.commentsSkippedCount).toBe(1);
    expect(result.errorCount).toBe(1);
    expect(result.errors[0]?.code).toBe('PLATFORM_MISMATCH');
    expect(
      result.warnings.some((warning) => warning.includes('does not match batch platform')),
    ).toBe(true);
    expect(countRows(database, 'social_comments')).toBe(0);
  });

  it('processes a comments-only batch against a stored post', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    await service.ingestBatch(batchInput);
    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';

    const result = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-comments',
      records: [],
      comments: [redditComment],
    });

    expect(result.postCount).toBe(0);
    expect(result.commentCount).toBe(1);
    expect(result.commentsImportedCount).toBe(1);
    expect(result.commentIds).toHaveLength(1);
    expect(comments.listByPost(postId)).toHaveLength(1);
  });

  it('resolves a comment parent and skips an orphan', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    const result = await service.ingestBatch({
      ...batchInput,
      comments: [
        { ...redditComment, externalId: 'c-1' },
        { ...redditComment, externalId: 'c-2', parentExternalId: 'c-1' },
        { ...redditComment, externalId: 'c-3', postExternalId: 'missing-post' },
      ],
    });

    expect(result.commentCount).toBe(2);
    expect(result.commentsImportedCount).toBe(2);
    expect(result.commentsSkippedCount).toBe(1);
    expect(result.errors[0]?.code).toBe('COMMENT_POST_NOT_FOUND');
    expect(result.warnings.some((warning) => warning.includes('missing-post'))).toBe(true);

    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    const stored = comments.listByPost(postId);
    expect(stored.find((comment) => comment.externalId === 'c-2')?.parentId).toBe(
      stored.find((comment) => comment.externalId === 'c-1')?.id,
    );
    expect(new Set(result.commentIds)).toEqual(new Set(stored.map((comment) => comment.id)));
  });

  it('reports a replayed comment as skipped and does not duplicate its evidence', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    await service.ingestBatch({ ...batchInput, comments: [redditComment] });
    const evidenceAfterFirst = countRows(database, 'evidence');

    const replay = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-replay',
      comments: [redditComment],
    });

    expect(replay.commentsImportedCount).toBe(0);
    expect(replay.commentsUpdatedCount).toBe(0);
    expect(replay.commentsSkippedCount).toBe(1);
    expect(countRows(database, 'evidence')).toBe(evidenceAfterFirst);

    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    expect(comments.listByPost(postId)).toHaveLength(1);
  });

  it('counts a comment with a new observation as updated', async () => {
    const database = testDatabase();
    const service = createService(database);
    const observedAt = '2026-12-12T13:00:00.000Z';

    await service.ingestBatch({ ...batchInput, comments: [redditComment] });
    const evidenceAfterFirst = countRows(database, 'evidence');

    const result = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-2',
      comments: [
        {
          ...redditComment,
          provenance: { ...redditComment.provenance, capturedAt: observedAt },
        },
      ],
    });

    expect(result.commentsImportedCount).toBe(0);
    expect(result.commentsUpdatedCount).toBe(1);
    expect(result.commentsSkippedCount).toBe(0);
    expect(countRows(database, 'evidence')).toBe(evidenceAfterFirst + 1);
  });

  it('skips a partial recapture that omits coalesced comment fields', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);
    const fullComment: SocialCaptureComment = {
      ...redditComment,
      externalId: 'comment-partial',
      metrics: { likeCount: 7, commentCount: 2 },
    };
    const partialComment: SocialCaptureComment = {
      schemaVersion: 1,
      captureId: 'capture-comment-partial',
      platform: 'reddit',
      postExternalId: 'r-1',
      externalId: 'comment-partial',
      text: redditComment.text,
      provenance: redditComment.provenance,
    };

    await service.ingestBatch({ ...batchInput, comments: [fullComment] });
    const evidenceAfterFirst = countRows(database, 'evidence');

    const replay = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-partial',
      comments: [partialComment],
    });

    expect(replay.commentsImportedCount).toBe(0);
    expect(replay.commentsUpdatedCount).toBe(0);
    expect(replay.commentsSkippedCount).toBe(1);
    expect(countRows(database, 'evidence')).toBe(evidenceAfterFirst);

    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    const stored = comments.listByPost(postId);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.likeCount).toBe(7);
    expect(stored[0]?.replyCount).toBe(2);
    expect(stored[0]?.publishedAt).toBe(redditComment.publishedAt);
  });

  it('refreshes comment text on replay without duplicating it', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    await service.ingestBatch({ ...batchInput, comments: [redditComment] });
    const evidenceAfterFirst = countRows(database, 'evidence');

    const replay = await service.ingestBatch({
      ...batchInput,
      comments: [{ ...redditComment, text: 'edited text' }],
    });

    expect(replay.commentsImportedCount).toBe(0);
    expect(replay.commentsUpdatedCount).toBe(1);
    expect(countRows(database, 'evidence')).toBe(evidenceAfterFirst);

    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    const stored = comments.listByPost(postId);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.text).toBe('edited text');
  });

  it('keeps an unknown parent comment top-level with a warning', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    const result = await service.ingestBatch({
      ...batchInput,
      comments: [{ ...redditComment, externalId: 'c-1', parentExternalId: 'missing-parent' }],
    });

    expect(result.commentCount).toBe(1);
    expect(result.warnings.some((warning) => warning.includes('missing-parent'))).toBe(true);

    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    expect(comments.listByPost(postId)[0]?.parentId).toBeUndefined();
  });

  it('writes text and metric evidence for a comment', async () => {
    const database = testDatabase();
    const service = createService(database);
    const posts = new SocialPostRepository(database.db);
    const comments = new SocialCommentRepository(database.db);

    await service.ingestBatch({
      ...batchInput,
      comments: [{ ...redditComment, externalId: 'c-evidence', metrics: { likeCount: 7 } }],
    });

    const evidence = new EvidenceRepository(database.db).listBySource(
      'user_provided',
      'comment:reddit:c-evidence',
    );
    expect(new Set(evidence.map((entry) => entry.fieldPath))).toEqual(new Set(['metrics', 'text']));
    const textEvidence = evidence.find((entry) => entry.fieldPath === 'text');
    expect(textEvidence?.metadata).toMatchObject({
      platform: 'reddit',
      postExternalId: 'r-1',
    });

    const postId = posts.findByPlatformExternalId('reddit', 'r-1')?.id ?? '';
    expect(comments.listByPost(postId)[0]?.evidenceId).toBe(textEvidence?.id);
  });

  it('skips an invalid comment with a warning and an error', async () => {
    const database = testDatabase();
    const service = createService(database);
    const comments = new SocialCommentRepository(database.db);

    const result = await service.ingestBatch({
      ...batchInput,
      comments: [{ ...redditComment, text: '' }],
    });

    expect(result.commentCount).toBe(0);
    expect(result.commentsSkippedCount).toBe(1);
    expect(result.errorCount).toBe(1);
    expect(result.errors[0]?.code).toBe('INVALID_COMMENT');
    expect(result.warnings.some((warning) => warning.includes('comment'))).toBe(true);
    expect(comments.listByPost('missing')).toHaveLength(0);
  });

  it('keeps post and comment evidence ids in separate namespaces', async () => {
    const database = testDatabase();
    const service = createService(database);
    const sharedExternalId = 'shared-1';

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, externalId: sharedExternalId }],
      comments: [
        {
          ...redditComment,
          externalId: sharedExternalId,
          postExternalId: sharedExternalId,
          metrics: { likeCount: 7 },
        },
      ],
    });

    expect(result.commentCount).toBe(1);
    const evidenceRepository = new EvidenceRepository(database.db);
    const postEvidence = evidenceRepository.listBySource(
      'user_provided',
      `reddit:${sharedExternalId}`,
    );
    const commentEvidenceRows = evidenceRepository.listBySource(
      'user_provided',
      `comment:reddit:${sharedExternalId}`,
    );
    // title/text/url/publishedAt/metrics for the post, text/metrics for the comment.
    expect(postEvidence).toHaveLength(5);
    expect(commentEvidenceRows).toHaveLength(2);
    expect(
      commentEvidenceRows.every((entry) => entry.sourceId === `comment:reddit:${sharedExternalId}`),
    ).toBe(true);
    const textEvidence = [...postEvidence, ...commentEvidenceRows].filter(
      (entry) => entry.fieldPath === 'text',
    );
    expect(textEvidence).toHaveLength(2);
    expect(new Set(textEvidence.map((entry) => entry.id)).size).toBe(2);

    const comment = new SocialCommentRepository(database.db)
      .listByPost(result.postIds[0] ?? '')
      .find((entry) => entry.externalId === sharedExternalId);
    const commentEvidence = commentEvidenceRows.find((entry) => entry.id === comment?.evidenceId);
    expect(commentEvidence?.metadata).toMatchObject({ postExternalId: sharedExternalId });

    const post = new SocialPostRepository(database.db).findByPlatformExternalId(
      'reddit',
      sharedExternalId,
    );
    expect(post?.evidenceId).not.toBe(comment?.evidenceId);
  });

  it('writes a social_post_listings row for an exact match', async () => {
    const database = testDatabase();
    const listing = seedEtsyListing(database);
    const postListings = new SocialPostListingRepository(database.db);
    const service = createService(database, {
      productLinkResolver: createListingResolver(database),
    });

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'] }],
    });

    expect(result.linksInserted).toBe(1);
    expect(result.linksUpdated).toBe(0);
    const links = postListings.listByListing(listing.id);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      mentionType: 'product_link',
      method: 'url',
      confidence: 1,
    });
    expect(links[0]?.evidenceId).toBe(result.evidenceByPostId[links[0]?.postId ?? '']);
  });

  it('keeps unresolved product URLs in attributes without writing a link', async () => {
    const database = testDatabase();
    const service = createService(database, {
      productLinkResolver: createListingResolver(database),
    });
    const productLinks = [
      'https://www.etsy.com/listing/999/missing-mug',
      'https://shop.example.test/products/mug',
    ];

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, productLinks }],
    });

    expect(result.linksInserted).toBe(0);
    expect(result.linksUpdated).toBe(0);
    expect(countRows(database, 'social_post_listings')).toBe(0);
    const post = new SocialPostRepository(database.db).findByPlatformExternalId('reddit', 'r-1');
    expect(post?.attributes).toMatchObject({ productLinks });
  });

  it('resolves product links before the transaction opens', async () => {
    const database = testDatabase();
    const listing = seedEtsyListing(database);
    const transactionStates: boolean[] = [];
    const resolver: SocialProductLinkResolver = async () => {
      // The synchronous prefix runs where the resolver is called: true would
      // mean the batch awaited it inside the transaction.
      transactionStates.push(database.sqlite.inTransaction);
      await Promise.resolve();
      return [
        {
          listingId: listing.id,
          mentionType: 'product_link',
          method: 'url',
          confidence: 1,
        },
      ];
    };
    const service = createService(database, { productLinkResolver: resolver });

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'] }],
    });

    expect(transactionStates).toEqual([false]);
    expect(result.linksInserted).toBe(1);
    expect(new SocialPostListingRepository(database.db).listByListing(listing.id)).toHaveLength(1);
  });

  it('reads existing link keys inside the write transaction', async () => {
    const database = testDatabase();
    const listing = seedEtsyListing(database);
    const postListings = new SocialPostListingRepository(database.db);
    const original = postListings.listByListingIds.bind(postListings);
    const readStates: boolean[] = [];
    postListings.listByListingIds = (listingIds) => {
      readStates.push(database.sqlite.inTransaction);
      return original(listingIds);
    };
    const service = new SocialIngestService({
      database,
      repositories: { postListings },
      productLinkResolver: () => [
        {
          listingId: listing.id,
          mentionType: 'product_link',
          method: 'url',
          confidence: 1,
        },
      ],
      now: () => new Date(NOW),
    });

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'] }],
    });

    // The read must see the transaction that writes the links, not the state
    // before it opened.
    expect(readStates).toEqual([true]);
    expect(result.linksInserted).toBe(1);
  });

  it('rolls the whole batch back when a link write fails', async () => {
    const database = testDatabase();
    seedEtsyListing(database);
    class FailingPostListings extends SocialPostListingRepository {
      override upsertMany(): never {
        throw new Error('product link write failed');
      }
    }
    const service = new SocialIngestService({
      database,
      repositories: { postListings: new FailingPostListings(database.db) },
      productLinkResolver: createListingResolver(database),
      now: () => new Date(NOW),
    });

    await expect(
      service.ingestBatch({
        ...batchInput,
        records: [
          { ...redditPost, productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'] },
        ],
        comments: [redditComment],
      }),
    ).rejects.toThrow('product link write failed');

    // The failure happens after posts, metrics, comments and evidence were
    // written, so only a real transaction rollback leaves nothing behind.
    expect(countRows(database, 'social_posts')).toBe(0);
    expect(countRows(database, 'social_post_metrics')).toBe(0);
    expect(countRows(database, 'social_comments')).toBe(0);
    expect(countRows(database, 'social_post_listings')).toBe(0);
    expect(countRows(database, 'evidence')).toBe(0);
  });

  it('updates a replayed product link instead of inserting a duplicate', async () => {
    const database = testDatabase();
    const listing = seedEtsyListing(database);
    const postListings = new SocialPostListingRepository(database.db);
    const service = createService(database, {
      productLinkResolver: createListingResolver(database),
    });
    const linkedPost = {
      ...redditPost,
      productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'],
    };

    const first = await service.ingestBatch({ ...batchInput, records: [linkedPost] });
    const replay = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-replay',
      records: [linkedPost],
    });

    expect(first.linksInserted).toBe(1);
    expect(replay.linksInserted).toBe(0);
    expect(replay.linksUpdated).toBe(1);
    expect(postListings.listByListing(listing.id)).toHaveLength(1);
  });

  it('uses the stored post id for product link foreign keys', async () => {
    const database = testDatabase();
    const listing = seedEtsyListing(database);
    const postListings = new SocialPostListingRepository(database.db);
    const service = createService(database, {
      productLinkResolver: createListingResolver(database),
    });

    new SocialPostRepository(database.db).upsert({
      id: 'legacy-post',
      platform: 'reddit',
      externalId: 'r-1',
      kind: 'post',
      url: redditPost.url,
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
    });

    const result = await service.ingestBatch({
      ...batchInput,
      records: [{ ...redditPost, productLinks: ['https://www.etsy.com/listing/123/ceramic-mug'] }],
    });

    expect(result.postIds).toEqual(['legacy-post']);
    expect(result.linksInserted).toBe(1);
    expect(postListings.listByListing(listing.id)[0]?.postId).toBe('legacy-post');
  });
});

describe('SocialIngestService.computeAndStoreSignals', () => {
  it('emits a pain point for a comment-only run', async () => {
    const database = testDatabase();
    const service = createService(database);
    await service.ingestBatch({ ...batchInput, batchId: 'batch-posts' });
    const negative = 'The seal is weak and it leaks';
    const ingested = await service.ingestBatch({
      ...batchInput,
      batchId: 'batch-comments',
      records: [],
      comments: ['c1', 'c2', 'c3'].map((externalId) => ({
        ...redditComment,
        captureId: `capture-${externalId}`,
        externalId,
        text: negative,
      })),
    });
    expect(ingested.commentCount).toBe(3);

    const stored = new SocialCommentRepository(database.db).listByRun('run-1');
    expect(stored).toHaveLength(3);

    const signals = service.computeAndStoreSignals({
      subject: { type: 'keyword', id: 'keyword-ceramics' },
      posts: [],
      comments: stored.map((comment) => ({
        id: comment.id,
        text: comment.text ?? '',
        evidenceId: comment.evidenceId,
      })),
      platform: 'reddit',
      window: { from: '2026-12-01T00:00:00.000Z', to: NOW },
      now: NOW,
    });

    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      signalType: 'pain_point',
      platform: 'reddit',
      sampleSize: 3,
    });
    const evidenceIds = signals[0]?.evidenceIds ?? [];
    expect([...evidenceIds].sort((left, right) => left.localeCompare(right))).toEqual(
      stored
        .map((comment) => comment.evidenceId)
        .filter((id): id is string => id !== undefined)
        .sort((left, right) => left.localeCompare(right)),
    );
    expect(countRows(database, 'social_signals')).toBe(1);
  });

  it('does not persist a comment signal whose comments carry no evidence', () => {
    const database = testDatabase();
    const service = createService(database);
    const warnings: string[] = [];

    const signals = service.computeAndStoreSignals({
      subject: { type: 'keyword', id: 'keyword-ceramics' },
      posts: [],
      comments: Array.from({ length: 10 }, (_, index) => ({
        id: `comment-${index}`,
        text: 'The seal is weak and it leaks',
      })),
      platform: 'reddit',
      window: { from: '2026-12-01T00:00:00.000Z', to: NOW },
      now: NOW,
      onWarning: (message) => warnings.push(message),
    });

    expect(signals).toEqual([]);
    expect(countRows(database, 'social_signals')).toBe(0);
    expect(warnings).toEqual([]);
  });

  it('skips signals without evidence and warns', () => {
    const database = testDatabase();
    const service = createService(database);
    const warnings: string[] = [];

    const signals = service.computeAndStoreSignals({
      subject: { type: 'niche', id: 'niche-mugs' },
      posts: [minimalPost()],
      window: { from: '2026-12-01T00:00:00Z', to: NOW },
      now: NOW,
      onWarning: (message) => warnings.push(message),
    });

    expect(signals).toEqual([]);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('no evidence');
    expect(countRows(database, 'social_signals')).toBe(0);
  });
});

describe('createCoreContainer social wiring', () => {
  it('exposes social repositories and the ingest service', () => {
    const database = testDatabase();
    const container = createCoreContainer({
      database,
      now: () => new Date(NOW),
      createId: () => 'run-container',
    });

    try {
      expect(container.socialIngestService).toBeInstanceOf(SocialIngestService);
      expect(container.repositories.socialAuthors).toBeDefined();
      expect(container.repositories.socialPosts).toBeDefined();
      expect(container.repositories.socialComments).toBeDefined();
      expect(container.repositories.socialMetrics).toBeDefined();
      expect(container.repositories.socialTrends).toBeDefined();
      expect(container.repositories.socialSignals).toBeDefined();
      expect(container.repositories.socialIngestRuns).toBeDefined();
      expect(container.repositories.socialPostListings).toBeDefined();
    } finally {
      container.close();
    }
  });
});
