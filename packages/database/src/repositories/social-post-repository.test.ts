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

  it('keeps stored content when a replay omits its optional fields', () => {
    const first = repository.upsert(postInput());
    const replay = repository.upsert(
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
        evidenceId: undefined,
        attributes: { music: 'updated' },
        lastSeenAt: '2026-12-05T00:00:00.000Z',
      }),
    );

    expect(replay.id).toBe(first.id);
    expect(replay.title).toBe('Linen tote review');
    expect(replay.text).toBe('An honest review of the linen tote');
    expect(replay.language).toBe('en');
    expect(replay.authorExternalId).toBe('creator-1');
    expect(replay.authorHandle).toBe('creator');
    expect(replay.authorDisplayName).toBe('Creator');
    expect(replay.authorFollowerCount).toBe(1200);
    expect(replay.lastIngestRunId).toBe('run-1');
    expect(replay.publishedAt).toBe('2026-12-01T10:00:00.000Z');
    expect(replay.contentHash).toBe('hash-1');
    expect(replay.authState).toBe('anonymous');
    // Provenance columns still come from the newest observation.
    expect(replay.attributes).toEqual({ music: 'updated' });
    expect(replay.lastSeenAt).toBe('2026-12-05T00:00:00.000Z');
    expect(replay.firstSeenAt).toBe('2026-12-02T00:00:00.000Z');
  });

  it('merges replayed attributes so a partial capture cannot erase productLinks', () => {
    const productLinks = [{ listingId: 'listing-1', confidence: 0.9 }];
    repository.upsert(postInput({ attributes: { productLinks, music: 'original' } }));

    const partial = repository.upsert(postInput({ attributes: undefined }));
    expect(partial.attributes).toEqual({ productLinks, music: 'original' });

    const patchedLinks = [{ listingId: 'listing-2', confidence: 0.8 }];
    const patched = repository.upsert(postInput({ attributes: { productLinks: patchedLinks } }));
    expect(patched.attributes).toEqual({ productLinks: patchedLinks, music: 'original' });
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

  it('hides tombstoned posts from lists and search but keeps updating them in place', () => {
    repository.upsert(
      postInput({
        id: 'post-live',
        externalId: 'tt-live',
        title: 'Linen tote review',
        text: 'The linen tote is sturdy',
      }),
    );
    repository.upsert(
      postInput({
        id: 'post-gone',
        externalId: 'tt-gone',
        title: 'Linen bag review',
        text: 'The linen bag is light',
      }),
    );

    // A replay that carries deletedAt writes the tombstone on the same row.
    const tombstoned = repository.upsert(
      postInput({
        id: 'ignored',
        externalId: 'tt-gone',
        title: 'Linen bag review (removed)',
        deletedAt: '2026-12-06T00:00:00.000Z',
      }),
    );
    expect(tombstoned.id).toBe('post-gone');
    expect(tombstoned.deletedAt).toBe('2026-12-06T00:00:00.000Z');

    expect(repository.listByPlatform('tiktok').map((post) => post.id)).toEqual(['post-live']);
    expect(repository.search('linen').map((post) => post.id)).toEqual(['post-live']);

    // The tombstone itself stays updatable in place, and a replay that omits
    // deletedAt cannot resurrect it.
    const replay = repository.upsert(
      postInput({
        id: 'ignored-again',
        externalId: 'tt-gone',
        title: 'Updated linen bag',
      }),
    );
    expect(replay.id).toBe('post-gone');
    expect(replay.title).toBe('Updated linen bag');
    expect(replay.deletedAt).toBe('2026-12-06T00:00:00.000Z');
    expect(repository.findByPlatformExternalId('tiktok', 'tt-gone')?.title).toBe(
      'Updated linen bag',
    );
    expect(repository.listByPlatform('tiktok').map((post) => post.id)).toEqual(['post-live']);
    expect(repository.search('updated').map((post) => post.id)).toEqual([]);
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

  it('filters FTS results by platform inside the query before the limit', () => {
    repository.upsertMany([
      postInput({
        id: 'post-tt-1',
        externalId: 'tt-1',
        platform: 'tiktok',
        title: 'Linen tote',
        text: 'Linen tote',
      }),
      postInput({
        id: 'post-tt-2',
        externalId: 'tt-2',
        platform: 'tiktok',
        title: 'Linen bag',
        text: 'Linen bag',
      }),
      postInput({
        id: 'post-ig-1',
        platform: 'instagram',
        externalId: 'ig-1',
        title: 'Linen scarf',
        text: 'Linen scarf with a much longer description so bm25 ranks it below the tiktok rows',
      }),
    ]);

    expect(
      repository
        .search('linen')
        .map((post) => post.id)
        .sort(),
    ).toEqual(['post-ig-1', 'post-tt-1', 'post-tt-2']);
    expect(
      repository
        .search('linen', 20, 'tiktok')
        .map((post) => post.id)
        .sort(),
    ).toEqual(['post-tt-1', 'post-tt-2']);
    // The platform predicate runs before LIMIT, so the single slot belongs to
    // the narrow platform even when an all-platform search would rank another
    // platform first.
    expect(repository.search('linen', 1, 'instagram').map((post) => post.id)).toEqual([
      'post-ig-1',
    ]);
    expect(repository.search('linen', 20, 'reddit')).toEqual([]);
  });

  it('upserts a post batch idempotently and finds it by external ids', () => {
    const input = postInput({
      id: 'sp-1',
      platform: 'reddit',
      externalId: 'r-1',
      kind: 'post',
      url: 'https://www.reddit.com/r/demo/comments/r-1/',
      firstSeenAt: '2026-12-02T00:00:00.000Z',
      lastSeenAt: '2026-12-02T00:00:00.000Z',
    });

    const first = repository.upsertMany([input]);
    const second = repository.upsertMany([
      { ...input, id: 'sp-ignored', title: 'updated', lastSeenAt: '2026-12-01T00:00:00.000Z' },
    ]);

    expect(first).toHaveLength(1);
    expect(first[0]?.id).toBe('sp-1');
    expect(second[0]?.id).toBe('sp-1');
    expect(second[0]?.title).toBe('updated');
    // A replay keeps the original id/firstSeenAt and never moves lastSeenAt backwards.
    expect(second[0]?.firstSeenAt).toBe('2026-12-02T00:00:00.000Z');
    expect(second[0]?.lastSeenAt).toBe('2026-12-02T00:00:00.000Z');
    expect(repository.findByPlatformExternalIds('reddit', ['r-1'])).toHaveLength(1);
    expect(repository.findByIds(['sp-1'])).toHaveLength(1);
    expect(repository.findByIds(['sp-1'])[0]?.title).toBe('updated');
  });

  it('deduplicates a post batch by platform/external id in input order', () => {
    const records = repository.upsertMany([
      postInput({ id: 'post-1', externalId: 'tt-1', title: 'first' }),
      postInput({ id: 'post-2', externalId: 'tt-2', title: 'second' }),
      postInput({ id: 'post-3', externalId: 'tt-1', title: 'last wins' }),
    ]);

    expect(records.map((record) => record.id)).toEqual(['post-3', 'post-2']);
    expect(records[0]?.title).toBe('last wins');
    expect(repository.listByPlatform('tiktok')).toHaveLength(2);

    expect(
      repository
        .findByPlatformExternalIds('tiktok', ['tt-2', 'missing', 'tt-1'])
        .map((record) => record.externalId),
    ).toEqual(['tt-2', 'tt-1']);
    expect(repository.findByPlatformExternalIds('reddit', ['tt-1'])).toEqual([]);

    expect(
      repository.findByIds(['post-2', 'missing', 'post-2']).map((record) => record.id),
    ).toEqual(['post-2']);
  });

  it('returns multiple findByIds rows in the caller order', () => {
    repository.upsertMany([
      postInput({ id: 'post-a', externalId: 'tt-a' }),
      postInput({ id: 'post-b', externalId: 'tt-b' }),
      postInput({ id: 'post-c', externalId: 'tt-c' }),
    ]);

    expect(
      repository
        .findByIds(['post-c', 'post-a', 'post-b', 'missing', 'post-a'])
        .map((record) => record.id),
    ).toEqual(['post-c', 'post-a', 'post-b']);
  });

  it('joins a caller transaction when writing a post batch', () => {
    const written = handle.db.transaction((tx) => {
      const records = repository.upsertMany([postInput()], tx);
      // Reads can join the same transaction and see the uncommitted batch.
      expect(repository.findByPlatformExternalIds('tiktok', ['tt-1'], tx)).toHaveLength(1);
      return records;
    });
    expect(written).toHaveLength(1);
    expect(repository.findByPlatformExternalId('tiktok', 'tt-1')).toBeDefined();

    expect(() =>
      handle.db.transaction((tx) => {
        repository.upsertMany([postInput({ id: 'post-tx', externalId: 'tt-tx' })], tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(repository.findByPlatformExternalId('tiktok', 'tt-tx')).toBeUndefined();
  });

  it('returns empty collections on an empty database', () => {
    expect(repository.listByPlatform('tiktok')).toEqual([]);
    expect(repository.search('linen')).toEqual([]);
    expect(repository.upsertMany([])).toEqual([]);
    expect(repository.findByPlatformExternalIds('reddit', [])).toEqual([]);
    expect(repository.findByIds([])).toEqual([]);
  });
});
