import { describe, expect, it } from 'vitest';

import { SocialCaptureRunDetailSchema } from '../ipc/api.ts';

import {
  SocialCaptureRunStatusSchema,
  SocialCaptureRunSummarySchema,
  SocialCaptureSubjectSchema,
  SocialCaptureTaskDepthSchema,
  SocialCommentSummarySchema,
  SocialStartCaptureInputSchema,
} from './social-capture.ts';
import { SocialPlatformSchema } from './social.ts';

const NOW = '2026-12-12T00:00:00.000Z';

const startInput = {
  platform: 'reddit' as const,
  target: { kind: 'search' as const, query: 'ceramic mug' },
  depth: 'posts_metrics_comments' as const,
  subject: { type: 'keyword' as const, id: 'keyword-1' },
};

const run = {
  id: 'run-1',
  platformId: 'reddit' as const,
  mode: 'task' as const,
  status: 'running' as const,
  query: 'ceramic mug',
  subject: { type: 'keyword' as const, id: 'keyword-1' },
  postCount: 12,
  commentCount: 3,
  errorCount: 0,
  warnings: [],
  errors: [],
  startedAt: NOW,
  createdAt: NOW,
};

const comment = {
  id: 'comment-1',
  postId: 'post-1',
  platformId: 'reddit' as const,
  externalId: 'c-1',
  collectedAt: NOW,
  evidenceIds: ['evidence-1'],
};

const postSummary = {
  id: 'post-1',
  platformId: 'reddit' as const,
  externalId: 'r-1',
  kind: 'thread' as const,
  url: 'https://www.reddit.com/r/demo/comments/r-1/demo/',
  lastSeenAt: NOW,
};

describe('SocialPlatformSchema', () => {
  it('keeps the six social platforms only', () => {
    expect(SocialPlatformSchema.options).toHaveLength(6);
  });
});

describe('SocialCaptureRunStatusSchema', () => {
  it('accepts every lifecycle status', () => {
    for (const status of ['pending', 'running', 'completed', 'partial', 'failed', 'cancelled']) {
      expect(SocialCaptureRunStatusSchema.parse(status)).toBe(status);
    }
  });

  it('rejects an unknown status', () => {
    expect(SocialCaptureRunStatusSchema.safeParse('paused').success).toBe(false);
    expect(SocialCaptureRunStatusSchema.safeParse(undefined).success).toBe(false);
  });
});

describe('SocialCaptureTaskDepthSchema', () => {
  it('accepts the three capture depths and rejects comments-only depth', () => {
    expect(SocialCaptureTaskDepthSchema.parse('posts')).toBe('posts');
    expect(SocialCaptureTaskDepthSchema.parse('posts_metrics')).toBe('posts_metrics');
    expect(SocialCaptureTaskDepthSchema.parse('posts_metrics_comments')).toBe(
      'posts_metrics_comments',
    );
    expect(SocialCaptureTaskDepthSchema.safeParse('comments').success).toBe(false);
  });
});

describe('SocialCaptureSubjectSchema', () => {
  it('requires both a type and an id', () => {
    expect(SocialCaptureSubjectSchema.parse({ type: 'listing', id: 'listing-1' })).toEqual({
      type: 'listing',
      id: 'listing-1',
    });
    expect(SocialCaptureSubjectSchema.safeParse({ type: 'listing' }).success).toBe(false);
    expect(SocialCaptureSubjectSchema.safeParse({ id: 'listing-1' }).success).toBe(false);
    expect(SocialCaptureSubjectSchema.safeParse({ type: 'unknown', id: 'x' }).success).toBe(false);
  });
});

describe('SocialStartCaptureInputSchema', () => {
  it('parses a search capture without optional caps', () => {
    const parsed = SocialStartCaptureInputSchema.parse(startInput);

    expect(parsed.platform).toBe('reddit');
    expect(parsed.target).toEqual({ kind: 'search', query: 'ceramic mug' });
    expect(parsed.maxItems).toBeUndefined();
    expect(parsed.window).toBeUndefined();
  });

  it('accepts a URL target, a declared window and every cap at its maximum', () => {
    const parsed = SocialStartCaptureInputSchema.parse({
      ...startInput,
      target: { kind: 'url', url: 'https://www.reddit.com/r/demo/comments/r-1/demo/' },
      query: 'ceramic mug',
      window: { from: '2026-11-01T00:00:00.000Z', to: NOW },
      maxItems: 100,
      maxPages: 5,
      maxDetailPosts: 30,
      maxCommentsPerPost: 100,
      maxComments: 500,
    });

    expect(parsed.maxDetailPosts).toBe(30);
    expect(parsed.window?.to).toBe(NOW);
  });

  it('rejects maxItems above 100 and maxDetailPosts above 30', () => {
    expect(SocialStartCaptureInputSchema.safeParse({ ...startInput, maxItems: 101 }).success).toBe(
      false,
    );
    expect(
      SocialStartCaptureInputSchema.safeParse({ ...startInput, maxDetailPosts: 31 }).success,
    ).toBe(false);
  });

  it('rejects every other cap above its design maximum', () => {
    expect(SocialStartCaptureInputSchema.safeParse({ ...startInput, maxPages: 6 }).success).toBe(
      false,
    );
    expect(
      SocialStartCaptureInputSchema.safeParse({ ...startInput, maxCommentsPerPost: 101 }).success,
    ).toBe(false);
    expect(
      SocialStartCaptureInputSchema.safeParse({ ...startInput, maxComments: 501 }).success,
    ).toBe(false);
  });

  it('rejects zero and fractional caps', () => {
    expect(SocialStartCaptureInputSchema.safeParse({ ...startInput, maxItems: 0 }).success).toBe(
      false,
    );
    expect(SocialStartCaptureInputSchema.safeParse({ ...startInput, maxPages: 1.5 }).success).toBe(
      false,
    );
  });

  it('requires a subject', () => {
    const { subject: _subject, ...withoutSubject } = startInput;

    expect(SocialStartCaptureInputSchema.safeParse(withoutSubject).success).toBe(false);
  });

  it('rejects an invalid URL target, platform, depth or window', () => {
    expect(
      SocialStartCaptureInputSchema.safeParse({
        ...startInput,
        target: { kind: 'url', url: 'not-a-url' },
      }).success,
    ).toBe(false);
    expect(
      SocialStartCaptureInputSchema.safeParse({ ...startInput, platform: 'facebook' }).success,
    ).toBe(false);
    expect(
      SocialStartCaptureInputSchema.safeParse({ ...startInput, depth: 'comments' }).success,
    ).toBe(false);
    expect(
      SocialStartCaptureInputSchema.safeParse({ ...startInput, window: { from: 'soon', to: NOW } })
        .success,
    ).toBe(false);
  });

  it('rejects blank queries and blank search targets', () => {
    expect(SocialStartCaptureInputSchema.safeParse({ ...startInput, query: '   ' }).success).toBe(
      false,
    );
    expect(
      SocialStartCaptureInputSchema.safeParse({
        ...startInput,
        target: { kind: 'search', query: '   ' },
      }).success,
    ).toBe(false);
  });
});

describe('SocialCaptureRunSummarySchema', () => {
  it('parses a minimal session run and keeps optional fields absent', () => {
    const parsed = SocialCaptureRunSummarySchema.parse({
      id: 'run-2',
      platformId: 'tiktok',
      mode: 'session',
      status: 'pending',
      postCount: 0,
      commentCount: 0,
      errorCount: 0,
      warnings: [],
      errors: [],
      createdAt: NOW,
    });

    expect(parsed.query).toBeUndefined();
    expect(parsed.subject).toBeUndefined();
    expect(parsed.startedAt).toBeUndefined();
    expect(parsed.completedAt).toBeUndefined();
    expect('query' in parsed).toBe(false);
  });

  it('parses a full task run with warnings and errors', () => {
    const parsed = SocialCaptureRunSummarySchema.parse({
      ...run,
      warnings: ['stopped at page 5'],
      errors: [{ code: 'RATE_LIMITED', message: 'The platform rate limited the capture' }],
      completedAt: NOW,
    });

    expect(parsed.warnings).toHaveLength(1);
    expect(parsed.errors[0]?.code).toBe('RATE_LIMITED');
    expect(parsed.completedAt).toBe(NOW);
  });

  it('rejects missing counts, negative counts and a bad timestamp', () => {
    const { postCount: _postCount, ...withoutPostCount } = run;

    expect(SocialCaptureRunSummarySchema.safeParse(withoutPostCount).success).toBe(false);
    expect(SocialCaptureRunSummarySchema.safeParse({ ...run, postCount: -1 }).success).toBe(false);
    expect(SocialCaptureRunSummarySchema.safeParse({ ...run, createdAt: 'today' }).success).toBe(
      false,
    );
  });

  it('rejects an unknown mode or status and unbounded error codes', () => {
    expect(SocialCaptureRunSummarySchema.safeParse({ ...run, mode: 'stream' }).success).toBe(false);
    expect(SocialCaptureRunSummarySchema.safeParse({ ...run, status: 'paused' }).success).toBe(
      false,
    );
    expect(
      SocialCaptureRunSummarySchema.safeParse({
        ...run,
        errors: [{ code: 'X'.repeat(65), message: 'too long' }],
      }).success,
    ).toBe(false);
  });
});

describe('SocialCommentSummarySchema', () => {
  it('parses a minimal comment and keeps optional fields absent', () => {
    const parsed = SocialCommentSummarySchema.parse(comment);

    expect(parsed.parentId).toBeUndefined();
    expect(parsed.text).toBeUndefined();
    expect(parsed.authorHandle).toBeUndefined();
    expect(parsed.publishedAt).toBeUndefined();
  });

  it('parses a reply with text, author and publication time', () => {
    const parsed = SocialCommentSummarySchema.parse({
      ...comment,
      parentId: 'comment-0',
      text: 'The lid leaks after a week.',
      authorHandle: 'demo_user',
      publishedAt: '2026-12-11T09:00:00.000Z',
      evidenceIds: ['evidence-1', 'evidence-2'],
    });

    expect(parsed.parentId).toBe('comment-0');
    expect(parsed.authorHandle).toBe('demo_user');
    expect(parsed.evidenceIds).toHaveLength(2);
  });

  it('requires the post, platform, collected time and evidence ids', () => {
    const { postId: _postId, ...withoutPost } = comment;
    const { collectedAt: _collectedAt, ...withoutCollectedAt } = comment;
    const { evidenceIds: _evidenceIds, ...withoutEvidence } = comment;

    expect(SocialCommentSummarySchema.safeParse(withoutPost).success).toBe(false);
    expect(SocialCommentSummarySchema.safeParse(withoutCollectedAt).success).toBe(false);
    expect(SocialCommentSummarySchema.safeParse(withoutEvidence).success).toBe(false);
    expect(
      SocialCommentSummarySchema.safeParse({ ...comment, platformId: 'facebook' }).success,
    ).toBe(false);
  });
});

describe('SocialCaptureRunDetailSchema', () => {
  it('bundles a run with bounded posts, comments and a truncation flag', () => {
    const parsed = SocialCaptureRunDetailSchema.parse({
      run,
      posts: [postSummary],
      comments: [comment],
      truncated: true,
    });

    expect(parsed.run.id).toBe('run-1');
    expect(parsed.posts).toHaveLength(1);
    expect(parsed.comments).toHaveLength(1);
    expect(parsed.truncated).toBe(true);
  });

  it('requires the run and the truncation flag', () => {
    expect(
      SocialCaptureRunDetailSchema.safeParse({ posts: [], comments: [], truncated: false }).success,
    ).toBe(false);
    expect(SocialCaptureRunDetailSchema.safeParse({ run, posts: [], comments: [] }).success).toBe(
      false,
    );
  });
});
