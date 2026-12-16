import { SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../../tests/setup/social-fixtures.ts';
import { createDefaultSocialAdapterRegistry } from '../../platforms/social-registry.ts';
import { parseHookMessage, type HookMessageEvent } from '../../host/social/bridge.ts';
import { SOCIAL_HOOK_CHANNEL } from '../../host/social/hook.ts';
import { createPageNormalizer, type SocialCaptureEnqueuePort } from './normalizer.ts';

const PAGE_URL = new URL('https://www.reddit.com/search/?q=ceramic+mug&type=posts');
const RESPONSE_URL = 'https://www.reddit.com/svc/shreddit/search/?q=ceramic+mug&type=posts';
const CAPTURED_AT = '2026-12-12T15:10:00.000Z';
const PARTIAL_CONTENT_TYPE = 'text/vnd.reddit.partial+html; charset=utf-8';

interface RedditFixtureBody {
  contentType: string;
  capturedAt: string;
  body: string;
}

class RecordingQueue implements SocialCaptureEnqueuePort {
  readonly posts: unknown[] = [];
  readonly comments: unknown[] = [];

  async enqueue(record: unknown): Promise<{ accepted: boolean }> {
    this.posts.push(record);
    return { accepted: true };
  }

  async enqueueComment(comment: unknown): Promise<{ accepted: boolean }> {
    this.comments.push(comment);
    return { accepted: true };
  }
}

function hookMessage(body: string): HookMessageEvent {
  return {
    source: window,
    origin: PAGE_URL.origin,
    data: {
      channel: SOCIAL_HOOK_CHANNEL,
      url: RESPONSE_URL,
      status: 200,
      contentType: PARTIAL_CONTENT_TYPE,
      body,
      pageUrl: PAGE_URL.href,
      capturedAt: CAPTURED_AT,
    },
  };
}

describe('Reddit HTML partial end-to-end', () => {
  it('carries a string body through the bridge, normalizer and Reddit adapter', async () => {
    const fixture = await loadSocialFixture<RedditFixtureBody>('reddit', 'search');

    expect(fixture.body.contentType).toBe('text/vnd.reddit.partial+html');
    const parsed = parseHookMessage(hookMessage(fixture.body.body), PAGE_URL);
    expect(parsed).toBeDefined();
    if (parsed === undefined) {
      return;
    }
    expect(typeof parsed.body).toBe('string');

    const queue = new RecordingQueue();
    const normalizer = createPageNormalizer({
      registry: createDefaultSocialAdapterRegistry(),
      queue,
      pageUrl: PAGE_URL,
    });

    const result = await normalizer.accept(parsed);

    expect(result).toEqual({ posts: 7, comments: 0, warnings: [] });
    expect(queue.posts).toHaveLength(7);
    expect(queue.comments).toHaveLength(0);

    const records = queue.posts.map((value) => SocialCaptureRecordSchema.parse(value));
    for (const record of records) {
      expect(record.platform).toBe('reddit');
      expect(record.kind).toBe('post');
      expect(record.externalId).toMatch(/^t3_[a-f0-9]{12}$/);
      expect(record.title).toMatch(/^text:[a-f0-9]{12}$/);
      expect(record.url).toMatch(
        /^https:\/\/www\.reddit\.com\/r\/subreddit_[a-f0-9]{12}\/comments\/[a-f0-9]{12}\/post_[a-f0-9]{12}\/$/,
      );
      expect(record.author?.externalId).toMatch(/^t2_[a-f0-9]{12}$/);
      expect(record.author?.handle).toMatch(/^name:[a-f0-9]{12}$/);
      expect(record.publishedAt).toBeDefined();
      expect(typeof record.metrics?.score).toBe('number');
      expect(typeof record.metrics?.commentCount).toBe('number');
      expect(record.attributes?.['subreddit']).toMatch(/^subreddit_[a-f0-9]{12}$/);
      expect(record.attributes?.['subredditId']).toMatch(/^t5_[a-f0-9]{12}$/);
      expect(record.attributes?.['snippet']).toMatch(/^text:[a-f0-9]{12}$/);
      expect(record.attributes?.['nsfw']).toBe(false);
      expect(record.attributes?.['spoiler']).toBe(false);
      expect(record.text).toBeUndefined();
      expect(record.productLinks).toBeUndefined();
    }

    expect(records.filter((record) => record.media !== undefined)).toHaveLength(5);
    expect(records.filter((record) => record.media?.[0]?.type === 'thumbnail')).toHaveLength(5);
  });
});
