import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { SocialPostRepository, type UpsertSocialPostInput } from './social-post-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialPostRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialPostRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function postInput(overrides: Partial<UpsertSocialPostInput> = {}): UpsertSocialPostInput {
  return {
    id: 'post-1',
    platform: 'tiktok',
    externalId: 'tt-1',
    kind: 'video',
    url: 'https://www.tiktok.com/@creator/video/tt-1',
    title: 'Linen tote review',
    text: 'An honest review of the linen tote',
    language: 'en',
    authorExternalId: 'creator-1',
    authorHandle: 'creator',
    authorDisplayName: 'Creator',
    authorFollowerCount: 1200,
    lastIngestRunId: 'run-1',
    publishedAt: '2026-12-01T10:00:00.000Z',
    firstSeenAt: '2026-12-02T00:00:00.000Z',
    lastSeenAt: '2026-12-02T00:00:00.000Z',
    contentHash: 'hash-1',
    authState: 'anonymous',
    attributes: { music: 'original' },
    qualityFlags: ['short'],
    ...overrides,
  };
}

describe('SocialPostRepository', () => {
  it('inserts a post and omits absent optional columns', () => {
    const record = repository.upsert(
      postInput({
        title: undefined,
        text: undefined,
        language: undefined,
        authorExternalId: undefined,
        authorHandle: undefined,
        authorDisplayName: undefined,
        authorFollowerCount: undefined,
        lastIngestRunId: undefined,
        publishedAt: undefined,
        contentHash: undefined,
        authState: undefined,
        attributes: undefined,
        qualityFlags: undefined,
      }),
    );

    expect(record).toEqual({
      id: 'post-1',
      platform: 'tiktok',
      externalId: 'tt-1',
      kind: 'video',
      url: 'https://www.tiktok.com/@creator/video/tt-1',
      firstSeenAt: '2026-12-02T00:00:00.000Z',
      lastSeenAt: '2026-12-02T00:00:00.000Z',
      attributes: {},
      qualityFlags: [],
    });
    expect(repository.findByPlatformExternalId('tiktok', 'tt-1')).toEqual(record);
    expect(repository.findByPlatformExternalId('instagram', 'tt-1')).toBeUndefined();
  });

  it('re-upserts by platform/external id and keeps the original id and firstSeenAt', () => {
    const first = repository.upsert(postInput());
    const second = repository.upsert(
      postInput({
        id: 'post-2',
        title: 'Updated title',
        lastSeenAt: '2026-12-05T00:00:00.000Z',
        firstSeenAt: '2026-12-05T00:00:00.000Z',
      }),
    );

    expect(second.id).toBe(first.id);
    expect(second.firstSeenAt).toBe('2026-12-02T00:00:00.000Z');
    expect(second.lastSeenAt).toBe('2026-12-05T00:00:00.000Z');
    expect(second.title).toBe('Updated title');
    expect(repository.listByPlatform('tiktok')).toHaveLength(1);
  });

  it('lists a platform newest published first, then id ascending, nulls last', () => {
    repository.upsert(
      postInput({
        id: 'post-b',
        externalId: 'tt-b',
        publishedAt: '2026-12-03T00:00:00.000Z',
      }),
    );
    repository.upsert(
      postInput({
        id: 'post-a',
        externalId: 'tt-a',
        publishedAt: '2026-12-03T00:00:00.000Z',
      }),
    );
    repository.upsert(
      postInput({
        id: 'post-old',
        externalId: 'tt-old',
        publishedAt: '2026-12-01T00:00:00.000Z',
      }),
    );
    repository.upsert(
      postInput({ id: 'post-null', externalId: 'tt-null', publishedAt: undefined }),
    );
    repository.upsert(
      postInput({
        id: 'post-ig',
        platform: 'instagram',
        externalId: 'ig-1',
        publishedAt: '2026-12-05T00:00:00.000Z',
      }),
    );

    expect(repository.listByPlatform('tiktok').map((post) => post.id)).toEqual([
      'post-a',
      'post-b',
      'post-old',
      'post-null',
    ]);
    expect(repository.listByPlatform('tiktok', 2).map((post) => post.id)).toEqual([
      'post-a',
      'post-b',
    ]);
    expect(repository.listByPlatform('pinterest')).toEqual([]);
  });

  it('searches title and text through FTS and refreshes on upsert', () => {
    repository.upsert(
      postInput({
        id: 'post-linen',
        externalId: 'tt-linen',
        title: 'Linen tote review',
        text: 'The linen tote is sturdy',
      }),
    );
    repository.upsert(
      postInput({
        id: 'post-cotton',
        externalId: 'tt-cotton',
        title: 'Cotton scarf review',
        text: 'Soft cotton scarf',
      }),
    );

    expect(
      repository
        .search('linen')
        .map((post) => post.id)
        .sort(),
    ).toEqual(['post-linen']);
    expect(
      repository
        .search('review')
        .map((post) => post.id)
        .sort(),
    ).toEqual(['post-cotton', 'post-linen']);
    expect(repository.search('linen', 1)).toHaveLength(1);
    expect(repository.search('   ')).toEqual([]);

    repository.upsert(
      postInput({
        id: 'post-linen',
        externalId: 'tt-linen',
        title: 'Wool tote review',
        text: 'The wool tote is sturdy',
      }),
    );
    expect(repository.search('linen')).toEqual([]);
    expect(repository.search('wool').map((post) => post.id)).toEqual(['post-linen']);
  });

  it('returns empty collections on an empty database', () => {
    expect(repository.listByPlatform('tiktok')).toEqual([]);
    expect(repository.search('linen')).toEqual([]);
  });
});
