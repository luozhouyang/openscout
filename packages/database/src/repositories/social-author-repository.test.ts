import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SocialAuthorRepository,
  type UpsertSocialAuthorInput,
} from './social-author-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialAuthorRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialAuthorRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

const FIRST_SEEN = '2026-12-01T10:00:00.000Z';
const LAST_SEEN = '2026-12-02T10:00:00.000Z';

function authorInput(overrides: Partial<UpsertSocialAuthorInput> = {}): UpsertSocialAuthorInput {
  return {
    id: 'author-1',
    platform: 'instagram',
    externalId: 'ig-42',
    handle: 'mug.maker',
    displayName: 'Mug Maker',
    avatarUrl: 'https://cdn.example.com/avatar.jpg',
    bio: 'Hand-thrown stoneware',
    profileUrl: 'https://www.instagram.com/mug.maker/',
    followerCount: 12_000,
    followingCount: 340,
    postCount: 210,
    isVerified: true,
    joinedAt: '2020-05-01T00:00:00.000Z',
    metadata: { source: 'extension' },
    firstSeenAt: FIRST_SEEN,
    lastSeenAt: LAST_SEEN,
    ...overrides,
  };
}

describe('SocialAuthorRepository', () => {
  it('inserts a full profile and reads it back by id and platform/external id', () => {
    const stored = repository.upsert(authorInput());

    expect(stored).toEqual({
      id: 'author-1',
      platform: 'instagram',
      externalId: 'ig-42',
      handle: 'mug.maker',
      displayName: 'Mug Maker',
      avatarUrl: 'https://cdn.example.com/avatar.jpg',
      bio: 'Hand-thrown stoneware',
      profileUrl: 'https://www.instagram.com/mug.maker/',
      followerCount: 12_000,
      followingCount: 340,
      postCount: 210,
      isVerified: true,
      joinedAt: '2020-05-01T00:00:00.000Z',
      metadata: { source: 'extension' },
      firstSeenAt: FIRST_SEEN,
      lastSeenAt: LAST_SEEN,
    });

    expect(repository.findById(stored.id)).toEqual(stored);
    expect(repository.findByPlatformExternalId('instagram', 'ig-42')).toEqual(stored);
    expect(repository.findByPlatformExternalId('tiktok', 'ig-42')).toBeUndefined();
    expect(repository.findByName('instagram', 'mug.maker')).toEqual([stored]);
    expect(repository.list()).toEqual([stored]);
  });

  it('omits absent optional columns instead of storing them as null', () => {
    const stored = repository.upsert({
      id: 'author-minimal',
      platform: 'reddit',
      externalId: 't2_minimal',
      firstSeenAt: FIRST_SEEN,
      lastSeenAt: FIRST_SEEN,
    });

    expect(stored).toEqual({
      id: 'author-minimal',
      platform: 'reddit',
      externalId: 't2_minimal',
      metadata: {},
      firstSeenAt: FIRST_SEEN,
      lastSeenAt: FIRST_SEEN,
    });
  });

  it('dedupes by platform + external id and keeps the original id and firstSeenAt', () => {
    const first = repository.upsert(authorInput());
    const second = repository.upsert(
      authorInput({
        id: 'author-2',
        handle: 'mug.maker.renamed',
        displayName: 'Mug Maker Studio',
        firstSeenAt: '2026-12-10T00:00:00.000Z',
        lastSeenAt: '2026-12-11T00:00:00.000Z',
      }),
    );

    expect(second.id).toBe(first.id);
    expect(second.firstSeenAt).toBe(FIRST_SEEN);
    expect(second.lastSeenAt).toBe('2026-12-11T00:00:00.000Z');
    expect(second.handle).toBe('mug.maker.renamed');
    expect(second.displayName).toBe('Mug Maker Studio');
    expect(repository.list()).toHaveLength(1);

    repository.upsert(
      authorInput({
        id: 'author-3',
        platform: 'tiktok',
        externalId: 'ig-42',
        firstSeenAt: FIRST_SEEN,
        lastSeenAt: FIRST_SEEN,
      }),
    );
    expect(repository.list()).toHaveLength(2);
  });

  it('keeps stored fields when a partial capture omits them', () => {
    const first = repository.upsert(authorInput());
    const partial = repository.upsert({
      platform: 'instagram',
      externalId: 'ig-42',
      handle: 'mug.maker.new',
      followerCount: 13_000,
      lastSeenAt: '2026-12-05T00:00:00.000Z',
    });

    expect(partial.id).toBe(first.id);
    expect(partial.handle).toBe('mug.maker.new');
    expect(partial.followerCount).toBe(13_000);
    expect(partial.displayName).toBe('Mug Maker');
    expect(partial.avatarUrl).toBe('https://cdn.example.com/avatar.jpg');
    expect(partial.bio).toBe('Hand-thrown stoneware');
    expect(partial.profileUrl).toBe('https://www.instagram.com/mug.maker/');
    expect(partial.followingCount).toBe(340);
    expect(partial.postCount).toBe(210);
    expect(partial.isVerified).toBe(true);
    expect(partial.joinedAt).toBe('2020-05-01T00:00:00.000Z');
    expect(partial.metadata).toEqual({ source: 'extension' });
    expect(partial.firstSeenAt).toBe(FIRST_SEEN);
  });

  it('moves lastSeenAt forward and never backward', () => {
    repository.upsert(authorInput());
    const forward = repository.upsert(
      authorInput({
        lastSeenAt: '2026-12-20T00:00:00.000Z',
        firstSeenAt: '2026-12-20T00:00:00.000Z',
      }),
    );
    expect(forward.firstSeenAt).toBe(FIRST_SEEN);
    expect(forward.lastSeenAt).toBe('2026-12-20T00:00:00.000Z');

    const backward = repository.upsert(
      authorInput({
        lastSeenAt: '2026-12-15T00:00:00.000Z',
        firstSeenAt: '2026-12-15T00:00:00.000Z',
      }),
    );
    expect(backward.firstSeenAt).toBe(FIRST_SEEN);
    expect(backward.lastSeenAt).toBe('2026-12-20T00:00:00.000Z');
  });

  it('merges metadata keys on upsert', () => {
    repository.upsert(authorInput({ metadata: { region: 'US', flags: { first: true } } }));
    const merged = repository.upsert(
      authorInput({ metadata: { source: 'replay', flags: { second: true } } }),
    );

    expect(merged.metadata).toEqual({
      region: 'US',
      source: 'replay',
      flags: { first: true, second: true },
    });
  });

  it('upsertMany dedupes a batch by platform + external id and last input wins', () => {
    const stored = repository.upsertMany([
      authorInput({ followerCount: 100, bio: 'first', lastSeenAt: LAST_SEEN }),
      authorInput({
        id: 'author-2',
        followerCount: 200,
        bio: undefined,
        displayName: 'Mug Maker Latest',
        firstSeenAt: '2026-12-03T00:00:00.000Z',
        lastSeenAt: '2026-12-03T00:00:00.000Z',
      }),
      authorInput({
        id: 'author-tt',
        platform: 'tiktok',
        externalId: 'tt-9',
        handle: 'other',
      }),
    ]);

    expect(stored).toHaveLength(2);
    expect(repository.list()).toHaveLength(2);

    const instagram = repository.findByPlatformExternalId('instagram', 'ig-42');
    expect(instagram?.followerCount).toBe(200);
    expect(instagram?.displayName).toBe('Mug Maker Latest');
    expect(instagram?.firstSeenAt).toBe('2026-12-03T00:00:00.000Z');
    expect(instagram?.lastSeenAt).toBe('2026-12-03T00:00:00.000Z');
    expect(repository.findByPlatformExternalId('tiktok', 'tt-9')?.handle).toBe('other');
  });

  it('findByIds returns only known ids in one query', () => {
    const first = repository.upsert(authorInput());
    const second = repository.upsert(
      authorInput({ id: 'author-2', platform: 'tiktok', externalId: 'tt-1' }),
    );

    expect(repository.findByIds([first.id, second.id, 'missing', first.id])).toHaveLength(2);
    expect(repository.findByIds([])).toEqual([]);
  });
});
