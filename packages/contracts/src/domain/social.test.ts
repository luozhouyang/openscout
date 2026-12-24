import { describe, expect, it } from 'vitest';

import { SocialCaptureBatchSchema, SocialCaptureRecordSchema } from '../messaging/social.ts';
import {
  SocialCommentSchema,
  SocialPlatformSchema,
  SocialPostSchema,
  SocialProvenanceSchema,
  SocialSignalSchema,
  SocialTrendPointSchema,
} from './social.ts';

const collectedAt = '2026-12-12T10:00:00Z';

const provenance = {
  accessMethod: 'official-api',
  providerId: 'reddit',
  sourceUrl: 'https://www.reddit.com/r/demo/comments/abc123/demo/',
  collectedAt,
};

const post = {
  id: 'reddit:abc123',
  platformId: 'reddit',
  externalId: 'abc123',
  kind: 'thread',
  url: 'https://www.reddit.com/r/demo/comments/abc123/demo/',
  hashtags: [],
  mentions: [],
  media: [],
  productLinks: [],
  engagement: { score: 42, upvoteRatio: 0.91 },
  provenance,
  qualityFlags: [],
  attributes: {},
};

const captureRecord = {
  schemaVersion: 1,
  captureId: 'capture-1',
  platform: 'tiktok',
  externalId: '7300000000000000000',
  kind: 'short',
  url: 'https://www.tiktok.com/@demo/video/7300000000000000000',
  provenance: {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: 'https://www.tiktok.com/@demo/video/7300000000000000000',
    capturedAt: collectedAt,
  },
};

const signal = {
  id: 'signal-1',
  subjectType: 'listing',
  subjectId: 'listing-1',
  platformId: 'reddit',
  signalType: 'demand',
  confidence: 0.7,
  sampleSize: 42,
  window: { from: '2026-11-28T00:00:00Z', to: collectedAt },
  evidenceIds: ['evidence-1'],
  methodology: 'social-signal-v1',
  version: 'social-signal-v1',
  computedAt: collectedAt,
};

describe('SocialPlatformSchema', () => {
  it('accepts every supported platform', () => {
    for (const platform of ['tiktok', 'pinterest', 'reddit', 'instagram', 'youtube', 'x']) {
      expect(SocialPlatformSchema.parse(platform)).toBe(platform);
    }
  });

  it('rejects unknown or missing platforms', () => {
    expect(SocialPlatformSchema.safeParse('facebook').success).toBe(false);
    expect(SocialPlatformSchema.safeParse('').success).toBe(false);
    expect(SocialPlatformSchema.safeParse(undefined).success).toBe(false);
  });
});

describe('SocialPostSchema', () => {
  it('parses a post without optional fields', () => {
    const parsed = SocialPostSchema.parse(post);

    expect(parsed.title).toBeUndefined();
    expect(parsed.text).toBeUndefined();
    expect(parsed.language).toBeUndefined();
    expect(parsed.author).toBeUndefined();
    expect(parsed.publishedAt).toBeUndefined();
    expect(parsed.engagement).toEqual({ score: 42, upvoteRatio: 0.91 });
  });

  it('keeps optional fields when present', () => {
    const parsed = SocialPostSchema.parse({
      ...post,
      title: 'Does this mug keep coffee hot?',
      text: 'Long discussion body',
      language: 'en',
      author: {
        platformId: 'reddit',
        externalId: 'user-1',
        handle: 'demo',
        followerCount: 120,
        isVerified: false,
      },
      publishedAt: '2026-12-01T08:30:00Z',
      hashtags: ['coffee', 'mug'],
      media: [{ type: 'image', url: 'https://example.com/mug.jpg', width: 800, height: 600 }],
      productLinks: ['https://example.com/product/mug'],
      qualityFlags: ['duplicate'],
      attributes: { subreddit: 'demo' },
    });

    expect(parsed.author?.handle).toBe('demo');
    expect(parsed.publishedAt).toBe('2026-12-01T08:30:00Z');
    expect(parsed.media).toHaveLength(1);
  });

  it('requires an id, an external id and a valid url', () => {
    const { id: _id, ...withoutId } = post;
    const { externalId: _externalId, ...withoutExternalId } = post;
    const { url: _url, ...withoutUrl } = post;

    expect(SocialPostSchema.safeParse(withoutId).success).toBe(false);
    expect(SocialPostSchema.safeParse(withoutExternalId).success).toBe(false);
    expect(SocialPostSchema.safeParse(withoutUrl).success).toBe(false);
    expect(SocialPostSchema.safeParse({ ...post, url: 'not-a-url' }).success).toBe(false);
    expect(SocialPostSchema.safeParse({ ...post, platformId: 'myspace' }).success).toBe(false);
  });

  it('bounds quality flags', () => {
    const flags = Array.from({ length: 21 }, (_, index) => `flag-${index}`);
    expect(SocialPostSchema.safeParse({ ...post, qualityFlags: flags }).success).toBe(false);
  });
});

describe('SocialCommentSchema', () => {
  it('parses a minimal comment and an optional parent id', () => {
    const comment = {
      id: 'reddit:comment-1',
      postId: 'reddit:abc123',
      platformId: 'reddit' as const,
      externalId: 'comment-1',
      text: 'This broke after two weeks.',
      engagement: { likeCount: 3 },
      provenance,
    };

    expect(SocialCommentSchema.parse(comment).parentId).toBeUndefined();
    expect(SocialCommentSchema.parse({ ...comment, parentId: 'reddit:comment-0' }).parentId).toBe(
      'reddit:comment-0',
    );
  });

  it('requires comment text', () => {
    const { text: _text, ...withoutText } = {
      id: 'reddit:comment-1',
      postId: 'reddit:abc123',
      platformId: 'reddit' as const,
      externalId: 'comment-1',
      text: 'text',
      engagement: {},
      provenance,
    };

    expect(SocialCommentSchema.safeParse(withoutText).success).toBe(false);
  });
});

describe('SocialProvenanceSchema', () => {
  it('requires the collection timestamp', () => {
    const { collectedAt: _collectedAt, ...withoutTimestamp } = provenance;

    expect(SocialProvenanceSchema.safeParse(withoutTimestamp).success).toBe(false);
    expect(SocialProvenanceSchema.safeParse(provenance).success).toBe(true);
  });
});

describe('SocialTrendPointSchema', () => {
  it('parses a trend point with only required fields', () => {
    const parsed = SocialTrendPointSchema.parse({
      platformId: 'pinterest',
      term: 'cottagecore',
      kind: 'keyword',
      observedAt: collectedAt,
      provenance,
    });

    expect(parsed.rank).toBeUndefined();
    expect(parsed.value).toBeUndefined();
    expect(parsed.region).toBeUndefined();
  });

  it('rejects unknown trend kinds and non-numeric values', () => {
    const base = {
      platformId: 'pinterest',
      term: 'cottagecore',
      observedAt: collectedAt,
      provenance,
    };

    expect(SocialTrendPointSchema.safeParse({ ...base, kind: 'meme' }).success).toBe(false);
    expect(SocialTrendPointSchema.safeParse({ ...base, kind: 'keyword', value: -1 }).success).toBe(
      false,
    );
  });
});

describe('SocialSignalSchema', () => {
  it('accepts the inclusive score bounds of 0 and 100', () => {
    expect(SocialSignalSchema.parse({ ...signal, score: 0 }).score).toBe(0);
    expect(SocialSignalSchema.parse({ ...signal, score: 100 }).score).toBe(100);
  });

  it('rejects scores outside 0-100', () => {
    expect(SocialSignalSchema.safeParse({ ...signal, score: -1 }).success).toBe(false);
    expect(SocialSignalSchema.safeParse({ ...signal, score: 101 }).success).toBe(false);
  });

  it('leaves a missing score absent instead of defaulting to zero', () => {
    const parsed = SocialSignalSchema.parse(signal);

    expect(parsed.score).toBeUndefined();
    expect('score' in parsed).toBe(false);
  });

  it('bounds confidence to 0-1', () => {
    expect(SocialSignalSchema.safeParse({ ...signal, confidence: 0 }).success).toBe(true);
    expect(SocialSignalSchema.safeParse({ ...signal, confidence: 1 }).success).toBe(true);
    expect(SocialSignalSchema.safeParse({ ...signal, confidence: 1.5 }).success).toBe(false);
  });

  it('accepts a cross-platform aggregate with platform "*"', () => {
    expect(SocialSignalSchema.parse({ ...signal, platformId: '*' }).platformId).toBe('*');
    expect(SocialSignalSchema.safeParse({ ...signal, platformId: 'myspace' }).success).toBe(false);
  });

  it('requires evidence ids and a positive sample size', () => {
    const { evidenceIds: _evidenceIds, ...withoutEvidence } = signal;

    expect(SocialSignalSchema.safeParse(withoutEvidence).success).toBe(false);
    expect(SocialSignalSchema.safeParse({ ...signal, sampleSize: -1 }).success).toBe(false);
  });
});

describe('SocialCaptureRecordSchema', () => {
  it('parses a record with only required fields', () => {
    const parsed = SocialCaptureRecordSchema.parse(captureRecord);

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.title).toBeUndefined();
    expect(parsed.metrics).toBeUndefined();
    expect(parsed.raw).toBeUndefined();
  });

  it('rejects unsupported schema versions', () => {
    expect(
      SocialCaptureRecordSchema.safeParse({ ...captureRecord, schemaVersion: 2 }).success,
    ).toBe(false);
  });

  it('requires captureId, externalId and a valid url', () => {
    const { captureId: _captureId, ...withoutCaptureId } = captureRecord;
    const { externalId: _externalId, ...withoutExternalId } = captureRecord;
    const { url: _url, ...withoutUrl } = captureRecord;

    expect(SocialCaptureRecordSchema.safeParse(withoutCaptureId).success).toBe(false);
    expect(SocialCaptureRecordSchema.safeParse(withoutExternalId).success).toBe(false);
    expect(SocialCaptureRecordSchema.safeParse(withoutUrl).success).toBe(false);
    expect(
      SocialCaptureRecordSchema.safeParse({ ...captureRecord, platform: 'tumblr' }).success,
    ).toBe(false);
  });

  it('accepts optional author, metrics, media and attributes', () => {
    const parsed = SocialCaptureRecordSchema.parse({
      ...captureRecord,
      title: 'A demo short',
      text: 'Check out this mug',
      language: 'en',
      author: { externalId: 'author-1', handle: 'demo', followerCount: 1500 },
      publishedAt: '2026-12-01T08:30:00Z',
      metrics: { viewCount: 1000, likeCount: 50, upvoteRatio: 0.5 },
      hashtags: ['mug'],
      mentions: ['demoo'],
      media: [{ type: 'thumbnail', url: 'https://example.com/thumb.jpg' }],
      productLinks: ['https://example.com/product/mug'],
      attributes: { music: 'demo-audio' },
      raw: { item: 1 },
    });

    expect(parsed.author?.handle).toBe('demo');
    expect(parsed.metrics?.viewCount).toBe(1000);
    expect(parsed.raw).toEqual({ item: 1 });
  });

  it('bounds the raw payload', () => {
    expect(
      SocialCaptureRecordSchema.safeParse({ ...captureRecord, raw: { value: 'x' } }).success,
    ).toBe(true);
    expect(
      SocialCaptureRecordSchema.safeParse({ ...captureRecord, raw: 'x'.repeat(20_001) }).success,
    ).toBe(false);
  });
});

describe('SocialCaptureBatchSchema', () => {
  const batch = {
    batchId: 'batch-1',
    records: [captureRecord],
    done: true,
    warnings: [],
    capturedAt: collectedAt,
  };

  it('parses a single-record batch', () => {
    const parsed = SocialCaptureBatchSchema.parse(batch);

    expect(parsed.records).toHaveLength(1);
    expect(parsed.done).toBe(true);
  });

  it('rejects an empty batch', () => {
    expect(SocialCaptureBatchSchema.safeParse({ ...batch, records: [] }).success).toBe(false);
  });

  it('rejects more than 100 records', () => {
    const records = Array.from({ length: 101 }, (_, index) => ({
      ...captureRecord,
      captureId: `capture-${index}`,
    }));

    expect(SocialCaptureBatchSchema.safeParse({ ...batch, records }).success).toBe(false);
    expect(
      SocialCaptureBatchSchema.safeParse({ ...batch, records: records.slice(0, 100) }).success,
    ).toBe(true);
  });

  it('rejects more than 50 warnings', () => {
    const warnings = Array.from({ length: 51 }, (_, index) => `warning-${index}`);

    expect(SocialCaptureBatchSchema.safeParse({ ...batch, warnings }).success).toBe(false);
    expect(
      SocialCaptureBatchSchema.safeParse({ ...batch, warnings: warnings.slice(0, 50) }).success,
    ).toBe(true);
  });

  it('requires a boolean done flag', () => {
    expect(SocialCaptureBatchSchema.safeParse({ ...batch, done: 'yes' }).success).toBe(false);
  });
});
