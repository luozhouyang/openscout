import { describe, expect, it } from 'vitest';
import {
  SocialCaptureBatchPayloadSchema,
  SocialCaptureCommentSchema,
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
