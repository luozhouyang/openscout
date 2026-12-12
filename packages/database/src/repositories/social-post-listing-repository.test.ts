import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SocialPostListingRepository,
  type UpsertSocialPostListingInput,
} from './social-post-listing-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialPostListingRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialPostListingRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function linkInput(
  overrides: Partial<UpsertSocialPostListingInput> = {},
): UpsertSocialPostListingInput {
  return {
    postId: 'post-1',
    listingId: 'listing-1',
    mentionType: 'product_link',
    method: 'url',
    confidence: 0.95,
    evidenceId: 'evidence-1',
    createdAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('SocialPostListingRepository', () => {
  it('inserts a bridge row and maps absent optional fields as undefined', () => {
    const record = repository.upsert(linkInput({ evidenceId: undefined, reviewedAt: undefined }));

    expect(record).toEqual({
      postId: 'post-1',
      listingId: 'listing-1',
      mentionType: 'product_link',
      method: 'url',
      confidence: 0.95,
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    expect(repository.listByListing('listing-1')).toEqual([record]);
  });

  it('updates matching fields on replay but keeps createdAt', () => {
    repository.upsert(linkInput());
    const replay = repository.upsert(
      linkInput({
        mentionType: 'manual',
        method: 'manual',
        confidence: 1,
        reviewedAt: '2026-12-05T00:00:00.000Z',
        createdAt: '2026-12-09T00:00:00.000Z',
      }),
    );

    expect(replay).toMatchObject({
      mentionType: 'manual',
      method: 'manual',
      confidence: 1,
      reviewedAt: '2026-12-05T00:00:00.000Z',
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    expect(repository.listByListing('listing-1')).toHaveLength(1);
  });

  it('upserts a link batch in input order and keeps createdAt on replay', () => {
    const first = repository.upsertMany([
      linkInput({
        postId: 'post-1',
        listingId: 'listing-1',
        createdAt: '2026-12-02T00:00:00.000Z',
      }),
      linkInput({
        postId: 'post-2',
        listingId: 'listing-1',
        createdAt: '2026-12-03T00:00:00.000Z',
      }),
    ]);
    expect(first.map((link) => link.postId)).toEqual(['post-1', 'post-2']);

    const replay = repository.upsertMany([
      linkInput({
        postId: 'post-2',
        listingId: 'listing-1',
        confidence: 0.5,
        createdAt: '2026-12-09T00:00:00.000Z',
      }),
    ]);
    expect(replay[0]?.createdAt).toBe('2026-12-03T00:00:00.000Z');
    expect(replay[0]?.confidence).toBe(0.5);
    expect(repository.listByListing('listing-1')).toHaveLength(2);
  });

  it('deduplicates a link batch by post/listing in input order', () => {
    const records = repository.upsertMany([
      linkInput({ postId: 'post-1', listingId: 'listing-1', mentionType: 'brand' }),
      linkInput({ postId: 'post-2', listingId: 'listing-1' }),
      linkInput({ postId: 'post-1', listingId: 'listing-1', mentionType: 'manual' }),
    ]);

    expect(records.map((link) => link.postId)).toEqual(['post-1', 'post-2']);
    expect(records[0]?.mentionType).toBe('manual');
    expect(repository.listByListing('listing-1')).toHaveLength(2);
  });

  it('lists links for several listings newest created first, then post id ascending', () => {
    repository.upsertMany([
      linkInput({
        postId: 'post-b',
        listingId: 'listing-1',
        createdAt: '2026-12-03T00:00:00.000Z',
      }),
      linkInput({
        postId: 'post-a',
        listingId: 'listing-1',
        createdAt: '2026-12-03T00:00:00.000Z',
      }),
      linkInput({
        postId: 'post-old',
        listingId: 'listing-1',
        createdAt: '2026-12-01T00:00:00.000Z',
      }),
      linkInput({
        postId: 'post-x',
        listingId: 'listing-2',
        createdAt: '2026-12-04T00:00:00.000Z',
      }),
      linkInput({
        postId: 'post-y',
        listingId: 'listing-3',
        createdAt: '2026-12-05T00:00:00.000Z',
      }),
    ]);

    expect(
      repository
        .listByListingIds(['listing-1', 'listing-2'])
        .map((link) => `${link.listingId}:${link.postId}`),
    ).toEqual(['listing-2:post-x', 'listing-1:post-a', 'listing-1:post-b', 'listing-1:post-old']);
    expect(repository.listByListingIds([])).toEqual([]);
  });

  it('joins a caller transaction when writing a link batch', () => {
    expect(() =>
      handle.db.transaction((tx) => {
        repository.upsertMany([linkInput()], tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(repository.listByListing('listing-1')).toEqual([]);
  });

  it('lists links newest created first, then post id ascending', () => {
    repository.upsert(linkInput({ postId: 'post-b', createdAt: '2026-12-03T00:00:00.000Z' }));
    repository.upsert(linkInput({ postId: 'post-a', createdAt: '2026-12-03T00:00:00.000Z' }));
    repository.upsert(linkInput({ postId: 'post-old', createdAt: '2026-12-01T00:00:00.000Z' }));
    repository.upsert(linkInput({ postId: 'post-other', listingId: 'listing-2' }));

    expect(repository.listByListing('listing-1').map((link) => link.postId)).toEqual([
      'post-a',
      'post-b',
      'post-old',
    ]);
    expect(repository.listByListing('listing-1', 2).map((link) => link.postId)).toEqual([
      'post-a',
      'post-b',
    ]);
    expect(repository.listByListing('missing')).toEqual([]);
  });
});
