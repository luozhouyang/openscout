import { IpcMap } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createSocialIpcHandlers,
  SOCIAL_IPC_CHANNELS,
  SOCIAL_POSTS_PAGE_SIZE,
  SOCIAL_POSTS_PAGE_SIZE_MAX,
  type SocialPostRow,
  type SocialPostReadPort,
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

function fakePosts(overrides: Partial<SocialPostReadPort> = {}) {
  return {
    search: vi.fn<SocialPostReadPort['search']>(() => []),
    listByPlatform: vi.fn<SocialPostReadPort['listByPlatform']>(() => []),
    ...overrides,
  };
}

describe('social IPC surface', () => {
  it('exposes only the list channel', () => {
    expect(SOCIAL_IPC_CHANNELS).toEqual(['social.listPosts']);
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

  it('omits absent fields and truncates a long summary text', async () => {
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
    expect(summary?.text).toHaveLength(501);
    expect(summary?.text?.endsWith('…')).toBe(true);
    expect(
      IpcMap['social.listPosts'].output.safeParse({ items: [summary], total: 1, warnings: [] })
        .success,
    ).toBe(true);
  });
});

describe('social IPC registration', () => {
  it('dispatches the list channel through the router with contract validation', async () => {
    const router = createIpcRouter(
      {
        social: createSocialIpcHandlers({
          posts: fakePosts({ listByPlatform: () => [postRow()] }),
        }),
      },
      { rendererRoot: '/app/out/renderer' },
    );

    await expect(
      router.invoke('social.listPosts', FILE_EVENT, { platform: 'tiktok' }),
    ).resolves.toMatchObject({ total: 1 });
  });

  it('reports an unwired social service as NOT_IMPLEMENTED', async () => {
    const router = createIpcRouter({}, { rendererRoot: '/app/out/renderer' });
    await expect(router.invoke('social.listPosts', FILE_EVENT, {})).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});
