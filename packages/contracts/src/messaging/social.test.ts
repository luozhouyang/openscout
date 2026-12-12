import { describe, expect, it } from 'vitest';
import {
  SocialCaptureBatchPayloadSchema,
  SocialCaptureCommentSchema,
  SocialCaptureSessionRequestSchema,
  SocialCaptureTaskSchema,
  SocialCaptureStatusSchema,
} from './social.ts';

const comment = {
  schemaVersion: 1 as const,
  captureId: 'capture-comment-1',
  platform: 'reddit' as const,
  postExternalId: 'post-1',
  externalId: 'comment-1',
  parentExternalId: 'comment-0',
  text: 'The lid leaks after a week.',
  language: 'en',
  author: { externalId: 'author-1', handle: 'demo_user' },
  metrics: { score: 12, upvoteRatio: 0.8 },
  publishedAt: '2026-12-12T00:00:00.000Z',
  provenance: {
    accessMethod: 'user-assisted' as const,
    provider: 'chrome-extension',
    sourceUrl: 'https://www.reddit.com/r/demo/comments/post-1/',
    capturedAt: '2026-12-12T00:05:00.000Z',
  },
};

function captureRecord(index: number) {
  return {
    schemaVersion: 1 as const,
    captureId: `capture-record-${index}`,
    platform: 'reddit' as const,
    externalId: `post-${index}`,
    kind: 'post' as const,
    url: `https://www.reddit.com/r/demo/comments/post-${index}/`,
    provenance: {
      accessMethod: 'user-assisted' as const,
      provider: 'chrome-extension',
      sourceUrl: `https://www.reddit.com/r/demo/comments/post-${index}/`,
      capturedAt: '2026-12-12T00:05:00.000Z',
    },
  };
}

describe('social capture contracts', () => {
  it('accepts a comment with a parent and rejects a missing post reference', () => {
    expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
    const { postExternalId: _ignored, ...withoutPost } = comment;
    expect(SocialCaptureCommentSchema.safeParse(withoutPost).success).toBe(false);
  });

  it('accepts search and URL tasks with bounded caps', () => {
    expect(
      SocialCaptureTaskSchema.safeParse({
        taskId: 'task-1',
        platform: 'youtube',
        target: { kind: 'search', query: 'stoneware mug' },
        depth: 'posts_metrics_comments',
        maxItems: 100,
        maxPages: 5,
        maxDetailPosts: 10,
      }).success,
    ).toBe(true);
    expect(
      SocialCaptureTaskSchema.safeParse({
        taskId: 'task-2',
        platform: 'x',
        target: { kind: 'url', url: 'https://x.com/demo/status/1' },
        depth: 'posts_metrics_comments',
        maxDetailPosts: 31,
      }).success,
    ).toBe(false);
  });

  it('allows an empty done batch only', () => {
    const base = {
      batchId: 'batch-1',
      taskId: 'task-1',
      platform: 'reddit' as const,
      mode: 'task' as const,
      batchIndex: 2,
      records: [],
      done: true,
      warnings: [],
      capturedAt: '2026-12-12T00:00:00.000Z',
    };
    expect(SocialCaptureBatchPayloadSchema.safeParse(base).success).toBe(true);
    expect(SocialCaptureBatchPayloadSchema.safeParse({ ...base, done: false }).success).toBe(false);
  });

  it('rejects a batch whose comments belong to another platform', () => {
    const base = {
      batchId: 'batch-2',
      sessionId: 'session-1',
      platform: 'reddit' as const,
      mode: 'session' as const,
      batchIndex: 0,
      records: [],
      comments: [{ ...comment, platform: 'youtube' as const }],
      done: true,
      warnings: [],
      capturedAt: '2026-12-12T00:00:00.000Z',
    };
    expect(SocialCaptureBatchPayloadSchema.safeParse(base).success).toBe(false);
  });

  it('bounds a batch payload to 100 records', () => {
    const base = {
      batchId: 'batch-records',
      taskId: 'task-1',
      platform: 'reddit' as const,
      mode: 'task' as const,
      batchIndex: 0,
      done: true,
      warnings: [],
      capturedAt: '2026-12-12T00:00:00.000Z',
    };
    const records = Array.from({ length: 101 }, (_, index) => captureRecord(index));

    expect(
      SocialCaptureBatchPayloadSchema.safeParse({ ...base, records: records.slice(0, 100) })
        .success,
    ).toBe(true);
    expect(SocialCaptureBatchPayloadSchema.safeParse({ ...base, records }).success).toBe(false);
  });

  it('bounds a batch payload to 500 comments', () => {
    const base = {
      batchId: 'batch-comments',
      taskId: 'task-1',
      platform: 'reddit' as const,
      mode: 'task' as const,
      batchIndex: 0,
      records: [],
      done: true,
      warnings: [],
      capturedAt: '2026-12-12T00:00:00.000Z',
    };
    const comments = Array.from({ length: 501 }, (_, index) => ({
      ...comment,
      captureId: `capture-comment-${index}`,
      externalId: `comment-${index}`,
    }));

    expect(
      SocialCaptureBatchPayloadSchema.safeParse({ ...base, comments: comments.slice(0, 500) })
        .success,
    ).toBe(true);
    expect(SocialCaptureBatchPayloadSchema.safeParse({ ...base, comments }).success).toBe(false);
  });

  it('rejects a batch that carries both a taskId and a sessionId', () => {
    const batch = {
      batchId: 'batch-mixed',
      taskId: 'task-1',
      sessionId: 'session-1',
      platform: 'reddit' as const,
      mode: 'task' as const,
      batchIndex: 0,
      records: [captureRecord(0)],
      done: true,
      warnings: [],
      capturedAt: '2026-12-12T00:00:00.000Z',
    };

    expect(SocialCaptureBatchPayloadSchema.safeParse(batch).success).toBe(false);
  });

  it('rejects a record whose platform differs from the batch platform', () => {
    const batch = {
      batchId: 'batch-platform',
      taskId: 'task-1',
      platform: 'reddit' as const,
      mode: 'task' as const,
      batchIndex: 0,
      records: [{ ...captureRecord(0), platform: 'x' as const }],
      done: true,
      warnings: [],
      capturedAt: '2026-12-12T00:00:00.000Z',
    };

    expect(SocialCaptureBatchPayloadSchema.safeParse(batch).success).toBe(false);
  });

  it('validates a desktop session request', () => {
    const request = {
      requestId: 'session-request-1',
      platform: 'pinterest' as const,
      query: 'ceramic mug',
      subject: { type: 'keyword' as const, id: 'keyword-1' },
      caps: { maxItems: 20, maxPages: 5 },
    };

    expect(SocialCaptureSessionRequestSchema.safeParse(request).success).toBe(true);
    expect(
      SocialCaptureSessionRequestSchema.safeParse({ ...request, subject: undefined }).success,
    ).toBe(false);
    expect(
      SocialCaptureSessionRequestSchema.safeParse({ ...request, query: '   ' }).success,
    ).toBe(false);
    expect(
      SocialCaptureSessionRequestSchema.safeParse({
        ...request,
        caps: { maxItems: 101 },
      }).success,
    ).toBe(false);
  });

  it('validates terminal status values', () => {
    expect(
      SocialCaptureStatusSchema.safeParse({
        taskId: 'task-1',
        status: 'completed',
        progress: { posts: 2, comments: 3, pages: 1 },
      }).success,
    ).toBe(true);
    expect(SocialCaptureStatusSchema.safeParse({ taskId: 'task-1', status: 'done' }).success).toBe(
      false,
    );
  });
});
