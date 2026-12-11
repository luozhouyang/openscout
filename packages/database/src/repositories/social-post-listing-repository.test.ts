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
