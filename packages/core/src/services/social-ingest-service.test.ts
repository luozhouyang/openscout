import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type {
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialPost,
} from '@product-scout/contracts';
import {
  EvidenceRepository,
  ListingRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostListingRepository,
  SocialPostRepository,
  SocialSignalRepository,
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

const FIXTURES = new URL('../../../../tests/fixtures/social/zeeschuimer/', import.meta.url);
const NOW = '2026-12-12T12:00:00.000Z';

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(name, FIXTURES)), 'utf8');
}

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
  let counter = 0;
  return new SocialIngestService({
    database,
    now: () => new Date(NOW),
    createId: () => `run-${++counter}`,
    ...options,
  });
}

type CountableTable =
  | 'social_posts'
  | 'social_post_metrics'
  | 'social_post_listings'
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
      providerId: 'zeeschuimer',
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

describe('SocialIngestService.importZeeschuimer', () => {
  it('imports a TikTok export into posts, metrics and evidence', async () => {
    const database = testDatabase();
    const service = createService(database);

    const result = await service.importZeeschuimer({
      ndjson: fixture('tiktok.ndjson'),
      query: 'ceramics',
    });

    expect(result.status).toBe('completed');
    expect(result.recordCount).toBe(3);
    expect(result.importedCount).toBe(2);
    expect(result.updatedCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(result.errorCount).toBe(0);
    expect(result.postIds).toHaveLength(2);

    const runs = new SocialIngestRunRepository(database.db).list();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      kind: 'zeeschuimer-import',
      accessMethod: 'user-assisted',
      provider: 'zeeschuimer',
      status: 'completed',
      query: 'ceramics',
      platforms: ['tiktok'],
      recordCount: 3,
      importedCount: 2,
      updatedCount: 1,
      skippedCount: 0,
      errorCount: 0,
    });
    expect(runs[0]?.fileHash).toMatch(/^[0-9a-f]{64}$/);

    const posts = new SocialPostRepository(database.db).listByPlatform('tiktok');
    expect(posts).toHaveLength(2);
    const first = posts.find((post) => post.externalId === '7300000000000000001');
    expect(first?.attributes).toMatchObject({
      productLinks: ['https://shop.example.test/products/ceramic-mug'],
    });
    expect(first?.evidenceId).toMatch(/^evidence-social-/);

    expect(countRows(database, 'social_post_metrics')).toBe(3);

    const evidence = new EvidenceRepository(database.db).listBySource(
      'user_provided',
      'tiktok:7300000000000000001',
    );
    expect(evidence).toHaveLength(8);
    for (const entry of evidence) {
      expect(entry.methodology).toBe('zeeschuimer-ndjson-v1');
      expect(entry.sourceUrl).toBe(
        'https://www.tiktok.com/@demo_ceramics_studio/video/7300000000000000001',
      );
      expect(entry.metadata).toMatchObject({
        platform: 'tiktok',
        provider: 'zeeschuimer',
        accessMethod: 'user-assisted',
      });
      expect(entry.observedAt).not.toBeUndefined();
    }
  });

  it('streams an async iterable and hashes the same bytes as a string', async () => {
    const database = testDatabase();
    const service = createService(database);
    const content = fixture('instagram.ndjson');
    const split = Math.floor(content.length / 2);

    async function* chunks(): AsyncGenerator<string> {
      yield content.slice(0, split);
      yield content.slice(split);
    }

    const fromStream = await service.importZeeschuimer({ ndjson: chunks() });
    const fromString = await service.importZeeschuimer({ ndjson: content });

    expect(fromStream.status).toBe('completed');
    expect(fromStream.importedCount).toBe(2);
    expect(fromString.skippedCount).toBe(3);

    const runs = new SocialIngestRunRepository(database.db).list();
    expect(runs).toHaveLength(2);
    expect(runs[0]?.fileHash).toBe(runs[1]?.fileHash);
    expect(runs[0]?.fileHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('treats a replayed file as a no-op', async () => {
    const database = testDatabase();
    const service = createService(database);
    const ndjson = fixture('tiktok.ndjson');

    await service.importZeeschuimer({ ndjson });
    const postsBefore = countRows(database, 'social_posts');
    const metricsBefore = countRows(database, 'social_post_metrics');
    const evidenceBefore = countRows(database, 'evidence');

    const replay = await service.importZeeschuimer({ ndjson });

    expect(replay.status).toBe('completed');
    expect(replay.importedCount).toBe(0);
    expect(replay.updatedCount).toBe(0);
    expect(replay.skippedCount).toBe(3);
    expect(replay.errorCount).toBe(0);
    expect(countRows(database, 'social_posts')).toBe(postsBefore);
    expect(countRows(database, 'social_post_metrics')).toBe(metricsBefore);
    expect(countRows(database, 'evidence')).toBe(evidenceBefore);
  });

  it('reports malformed lines as partial instead of failing the file', async () => {
    const database = testDatabase();
    const service = createService(database);

    const result = await service.importZeeschuimer({ ndjson: fixture('malformed.ndjson') });

    expect(result.status).toBe('partial');
    expect(result.recordCount).toBe(5);
    expect(result.importedCount).toBe(1);
    expect(result.errorCount).toBe(4);
    expect(result.errors.map((error) => error.code)).toEqual(
      expect.arrayContaining([
        'INVALID_JSON',
        'UNKNOWN_PLATFORM',
        'MISSING_IMPORT_META',
        'MISSING_EXTERNAL_ID',
      ]),
    );
    expect(new SocialPostRepository(database.db).listByPlatform('tiktok')).toHaveLength(1);
  });

  it('fails an empty import instead of reporting a hollow success', async () => {
    const database = testDatabase();
    const service = createService(database);

    const result = await service.importZeeschuimer({ ndjson: '  \n\n' });

    expect(result.status).toBe('failed');
    expect(result.recordCount).toBe(0);
    expect(result.errorCount).toBe(1);
    expect(result.errors[0]?.code).toBe('NO_RECORDS');
    expect(new SocialIngestRunRepository(database.db).list()[0]?.status).toBe('failed');
  });

  it('computes and stores signals only when a subject is supplied', async () => {
    const database = testDatabase();
    const service = createService(database);
    const subject = { type: 'niche' as const, id: 'niche-mugs' };

    const withoutSubject = await service.importZeeschuimer({
      ndjson: fixture('tiktok.ndjson'),
    });
    expect(withoutSubject.signals).toEqual([]);

    const withSubject = await service.importZeeschuimer({
      ndjson: fixture('tiktok.ndjson'),
      subject,
    });

    expect(withSubject.signals.length).toBeGreaterThan(0);
    expect(withSubject.signals.map((signal) => signal.signalType).sort()).toEqual([
      'creator_attention',
      'demand',
      'viral_momentum',
    ]);

    const stored = new SocialSignalRepository(database.db).listBySubject(subject.type, subject.id);
    expect(stored).toHaveLength(withSubject.signals.length);
    for (const signal of stored) {
      expect(signal.evidenceIds.length).toBeGreaterThan(0);
      expect(signal.version).toBe('social-signal-v1');
      expect(signal.subjectType).toBe('niche');
      expect(signal.subjectId).toBe('niche-mugs');
    }
  });

  it('does not duplicate signals when the same window is recomputed', async () => {
    const database = testDatabase();
    const service = createService(database);
    const subject = { type: 'niche' as const, id: 'niche-mugs' };
    const ndjson = fixture('tiktok.ndjson');

    const first = await service.importZeeschuimer({ ndjson, subject });
    expect(first.signals.length).toBeGreaterThan(0);
    const countBefore = countRows(database, 'social_signals');

    const second = await service.importZeeschuimer({ ndjson, subject });

    expect(second.signals).toEqual([]);
    expect(countRows(database, 'social_signals')).toBe(countBefore);
  });

  it('resolves product links through the injected resolver', async () => {
    const database = testDatabase();
    const service = createService(database, {
      productLinkResolver: () => [{ listingId: 'listing-mug-set', confidence: 0.9 }],
    });

    await service.importZeeschuimer({ ndjson: fixture('pinterest.ndjson') });

    const links = new SocialPostListingRepository(database.db).listByListing('listing-mug-set');
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.mentionType).toBe('product_link');
      expect(link.method).toBe('url');
      expect(link.confidence).toBe(0.9);
    }
  });
});

describe('SocialIngestService.ingestRecords', () => {
  it('ingests already-mapped records through the same stages', async () => {
    const database = testDatabase();
    const service = createService(database);

    const record: SocialCaptureRecord = {
      schemaVersion: 1,
      captureId: 'capture-1',
      platform: 'x',
      externalId: 'x-post-1',
      kind: 'post',
      url: 'https://x.com/demo/status/x-post-1',
      text: 'A demo post about a stoneware mug.',
      metrics: { likeCount: 4, repostCount: 1 },
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'zeeschuimer',
        sourceUrl: 'https://x.com/demo/status/x-post-1',
        capturedAt: NOW,
      },
    };

    const result = await service.ingestRecords([record]);

    expect(result.status).toBe('completed');
    expect(result.importedCount).toBe(1);
    expect(result.errorCount).toBe(0);
    const post = new SocialPostRepository(database.db).findByPlatformExternalId('x', 'x-post-1');
    expect(post?.text).toBe('A demo post about a stoneware mug.');
    expect(countRows(database, 'social_post_metrics')).toBe(1);
  });

  it('counts an edited post as updated without duplicating evidence', async () => {
    const database = testDatabase();
    const service = createService(database);
    const base: SocialCaptureRecord = {
      schemaVersion: 1,
      captureId: 'capture-edit-1',
      platform: 'x',
      externalId: 'x-post-edit',
      kind: 'post',
      url: 'https://x.com/demo/status/x-post-edit',
      text: 'First version of the post.',
      metrics: { likeCount: 2 },
      provenance: {
        accessMethod: 'user-assisted',
        provider: 'zeeschuimer',
        sourceUrl: 'https://x.com/demo/status/x-post-edit',
        capturedAt: NOW,
      },
    };

    await service.ingestRecords([base]);
    const evidenceBefore = countRows(database, 'evidence');

    const result = await service.ingestRecords([{ ...base, text: 'Second version.' }]);

    expect(result.updatedCount).toBe(1);
    expect(result.importedCount).toBe(0);
    expect(result.skippedCount).toBe(0);
    expect(
      new SocialPostRepository(database.db).findByPlatformExternalId('x', 'x-post-edit')?.text,
    ).toBe('Second version.');
    expect(countRows(database, 'evidence')).toBe(evidenceBefore);
  });

  it('fails when every record violates the capture contract', async () => {
    const database = testDatabase();
    const service = createService(database);
    const invalid = { schemaVersion: 1 } as unknown as SocialCaptureRecord;

    const result = await service.ingestRecords([invalid]);

    expect(result.status).toBe('failed');
    expect(result.errorCount).toBe(1);
    expect(result.errors[0]?.code).toBe('INVALID_RECORD');
  });
});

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
      'reddit:c-evidence',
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
    const evidence = new EvidenceRepository(database.db).listBySource(
      'user_provided',
      `reddit:${sharedExternalId}`,
    );
    // title/text/url/publishedAt/metrics for the post, text/metrics for the comment.
    expect(evidence).toHaveLength(7);
    const textEvidence = evidence.filter((entry) => entry.fieldPath === 'text');
    expect(textEvidence).toHaveLength(2);
    expect(new Set(textEvidence.map((entry) => entry.id)).size).toBe(2);

    const comment = new SocialCommentRepository(database.db)
      .listByPost(result.postIds[0] ?? '')
      .find((entry) => entry.externalId === sharedExternalId);
    const commentEvidence = evidence.find((entry) => entry.id === comment?.evidenceId);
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
      return [{ listingId: listing.id }];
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
