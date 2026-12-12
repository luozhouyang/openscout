import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SocialCommentRepository,
  type UpsertSocialCommentInput,
} from './social-comment-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialCommentRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialCommentRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function commentInput(overrides: Partial<UpsertSocialCommentInput> = {}): UpsertSocialCommentInput {
  return {
    id: 'comment-1',
    postId: 'post-1',
    platform: 'tiktok',
    externalId: 'tc-1',
    parentId: 'tc-0',
    authorExternalId: 'author-1',
    authorHandle: 'commenter',
    authorDisplayName: 'Commenter',
    text: 'Does it hold a laptop?',
    language: 'en',
    likeCount: 12,
    replyCount: 2,
    publishedAt: '2026-12-02T10:00:00.000Z',
    collectedAt: '2026-12-03T00:00:00.000Z',
    sourceRunId: 'run-1',
    evidenceId: 'evidence-1',
    ...overrides,
  };
}

describe('SocialCommentRepository', () => {
  it('upserts many comments in input order', () => {
    const records = repository.upsertMany([
      commentInput(),
      commentInput({ id: 'comment-2', externalId: 'tc-2', text: 'Yes it does' }),
    ]);

    expect(records.map((comment) => comment.id)).toEqual(['comment-1', 'comment-2']);
    expect(records[1]?.text).toBe('Yes it does');
    expect(repository.listByPost('post-1')).toHaveLength(2);
  });

  it('updates content on replay while keeping the original id', () => {
    const first = repository.upsertMany([commentInput()]);
    const replay = repository.upsertMany([
      commentInput({
        id: 'comment-new-id',
        text: 'Updated comment',
        likeCount: 99,
        collectedAt: '2026-12-06T00:00:00.000Z',
      }),
    ]);

    expect(replay[0]?.id).toBe(first[0]?.id);
    expect(replay[0]?.text).toBe('Updated comment');
    expect(replay[0]?.likeCount).toBe(99);
    expect(replay[0]?.collectedAt).toBe('2026-12-06T00:00:00.000Z');
    expect(repository.listByPost('post-1')).toHaveLength(1);
  });

  it('keeps stored metadata on a text-only recapture', () => {
    repository.upsertMany([commentInput()]);
    const replay = repository.upsertMany([
      commentInput({
        text: 'Updated comment',
        parentId: undefined,
        authorExternalId: undefined,
        authorHandle: undefined,
        authorDisplayName: undefined,
        language: undefined,
        likeCount: undefined,
        replyCount: undefined,
        publishedAt: undefined,
        evidenceId: undefined,
        deletedAt: undefined,
      }),
    ]);

    expect(replay[0]?.text).toBe('Updated comment');
    expect(replay[0]?.parentId).toBe('tc-0');
    expect(replay[0]?.authorExternalId).toBe('author-1');
    expect(replay[0]?.authorHandle).toBe('commenter');
    expect(replay[0]?.authorDisplayName).toBe('Commenter');
    expect(replay[0]?.language).toBe('en');
    expect(replay[0]?.likeCount).toBe(12);
    expect(replay[0]?.replyCount).toBe(2);
    expect(replay[0]?.publishedAt).toBe('2026-12-02T10:00:00.000Z');
    expect(replay[0]?.evidenceId).toBe('evidence-1');
    expect(replay[0]?.collectedAt).toBe('2026-12-03T00:00:00.000Z');
    expect(replay[0]?.sourceRunId).toBe('run-1');
  });

  it('hides tombstoned comments from lists and search but keeps updating them in place', () => {
    repository.upsertMany([
      commentInput({
        id: 'comment-live',
        externalId: 'tc-live',
        text: 'The lid leaks',
      }),
      commentInput({
        id: 'comment-gone',
        externalId: 'tc-gone',
        text: 'The lid leaks even more',
      }),
    ]);

    // A replay that carries deletedAt writes the tombstone on the same row.
    const tombstoned = repository.upsertMany([
      commentInput({
        id: 'ignored',
        externalId: 'tc-gone',
        text: 'The lid leaks even more',
        deletedAt: '2026-12-06T00:00:00.000Z',
      }),
    ]);
    expect(tombstoned[0]?.id).toBe('comment-gone');
    expect(tombstoned[0]?.deletedAt).toBe('2026-12-06T00:00:00.000Z');

    expect(repository.listByPost('post-1').map((comment) => comment.id)).toEqual(['comment-live']);
    expect(repository.listByRun('run-1').map((comment) => comment.id)).toEqual(['comment-live']);
    expect(repository.search('leaks').map((comment) => comment.id)).toEqual(['comment-live']);

    // The tombstone itself stays updatable in place, and a replay that omits
    // deletedAt cannot resurrect it.
    const replay = repository.upsertMany([
      commentInput({
        id: 'ignored-again',
        externalId: 'tc-gone',
        text: 'Updated tombstone text',
      }),
    ]);
    expect(replay[0]?.id).toBe('comment-gone');
    expect(replay[0]?.text).toBe('Updated tombstone text');
    expect(replay[0]?.deletedAt).toBe('2026-12-06T00:00:00.000Z');
    expect(repository.findByPlatformExternalIds('tiktok', ['tc-gone'])[0]?.text).toBe(
      'Updated tombstone text',
    );
    expect(repository.listByPost('post-1').map((comment) => comment.id)).toEqual(['comment-live']);
    expect(repository.search('updated').map((comment) => comment.id)).toEqual([]);
  });

  it('lists a post newest published first, then id ascending, nulls last', () => {
    repository.upsertMany([
      commentInput({
        id: 'comment-b',
        externalId: 'tc-b',
        publishedAt: '2026-12-03T00:00:00.000Z',
      }),
      commentInput({
        id: 'comment-a',
        externalId: 'tc-a',
        publishedAt: '2026-12-03T00:00:00.000Z',
      }),
      commentInput({
        id: 'comment-old',
        externalId: 'tc-old',
        publishedAt: '2026-12-01T00:00:00.000Z',
      }),
      commentInput({ id: 'comment-null', externalId: 'tc-null', publishedAt: undefined }),
      commentInput({ id: 'comment-other', externalId: 'tc-other', postId: 'post-2' }),
    ]);

    expect(repository.listByPost('post-1').map((comment) => comment.id)).toEqual([
      'comment-a',
      'comment-b',
      'comment-old',
      'comment-null',
    ]);
    expect(repository.listByPost('post-1', 2).map((comment) => comment.id)).toEqual([
      'comment-a',
      'comment-b',
    ]);
    expect(repository.listByPost('missing')).toEqual([]);
  });

  it('finds comments by platform/external ids in caller order', () => {
    repository.upsertMany([
      commentInput({ id: 'comment-1', externalId: 'tc-1' }),
      commentInput({ id: 'comment-2', platform: 'reddit', externalId: 'rc-1' }),
    ]);

    expect(
      repository
        .findByPlatformExternalIds('tiktok', ['tc-1', 'missing'])
        .map((comment) => comment.id),
    ).toEqual(['comment-1']);
    expect(repository.findByPlatformExternalIds('reddit', ['tc-1'])).toEqual([]);
    expect(repository.findByPlatformExternalIds('tiktok', [])).toEqual([]);
  });

  it('lists a run cohort newest published first, then id ascending', () => {
    repository.upsertMany([
      commentInput({
        id: 'comment-run-old',
        externalId: 'tc-run-old',
        sourceRunId: 'run-1',
        publishedAt: '2026-12-01T00:00:00.000Z',
      }),
      commentInput({
        id: 'comment-run-new',
        externalId: 'tc-run-new',
        sourceRunId: 'run-1',
        publishedAt: '2026-12-03T00:00:00.000Z',
      }),
      commentInput({ id: 'comment-run-2', externalId: 'tc-run-2', sourceRunId: 'run-2' }),
      commentInput({ id: 'comment-untagged', externalId: 'tc-untagged', sourceRunId: undefined }),
      commentInput({
        id: 'comment-run-null',
        externalId: 'tc-run-null',
        sourceRunId: 'run-1',
        publishedAt: undefined,
      }),
    ]);

    expect(repository.listByRun('run-1').map((comment) => comment.id)).toEqual([
      'comment-run-new',
      'comment-run-old',
      'comment-run-null',
    ]);
    expect(repository.listByRun('run-1', 1).map((comment) => comment.id)).toEqual([
      'comment-run-new',
    ]);
    expect(repository.listByRun('missing')).toEqual([]);
  });

  it('searches comment text through FTS and refreshes on upsert', () => {
    repository.upsertMany([
      commentInput({ id: 'comment-leak', externalId: 'tc-leak', text: 'The lid leaks' }),
      commentInput({ id: 'comment-size', externalId: 'tc-size', text: 'Fits a laptop' }),
    ]);

    expect(repository.search('leaks').map((comment) => comment.id)).toEqual(['comment-leak']);
    expect(repository.search('laptop').map((comment) => comment.id)).toEqual(['comment-size']);
    expect(repository.search('   ')).toEqual([]);

    repository.upsertMany([
      commentInput({ id: 'comment-leak', externalId: 'tc-leak', text: 'The lid is sealed' }),
    ]);
    expect(repository.search('leaks')).toEqual([]);
    expect(repository.search('sealed').map((comment) => comment.id)).toEqual(['comment-leak']);
  });

  it('filters FTS results by platform inside the query before the limit', () => {
    repository.upsertMany([
      commentInput({
        id: 'comment-tt-1',
        externalId: 'tc-1',
        platform: 'tiktok',
        text: 'Linen tote question',
      }),
      commentInput({
        id: 'comment-tt-2',
        externalId: 'tc-2',
        platform: 'tiktok',
        text: 'Linen tote answer',
      }),
      commentInput({
        id: 'comment-rd-1',
        externalId: 'rc-1',
        platform: 'reddit',
        text: 'Linen tote with a much longer comment so bm25 ranks it below the tiktok rows',
      }),
    ]);

    expect(
      repository
        .search('linen')
        .map((comment) => comment.id)
        .sort(),
    ).toEqual(['comment-rd-1', 'comment-tt-1', 'comment-tt-2']);
    expect(
      repository
        .search('linen', 20, 'tiktok')
        .map((comment) => comment.id)
        .sort(),
    ).toEqual(['comment-tt-1', 'comment-tt-2']);
    // The platform predicate runs before LIMIT, so the single slot belongs to
    // the narrow platform even when an all-platform search would rank another
    // platform first.
    expect(repository.search('linen', 1, 'reddit').map((comment) => comment.id)).toEqual([
      'comment-rd-1',
    ]);
    expect(repository.search('linen', 20, 'instagram')).toEqual([]);
  });

  it('joins a caller transaction and deduplicates a comment batch', () => {
    const records = handle.db.transaction((tx) =>
      repository.upsertMany(
        [
          commentInput({ id: 'comment-a', externalId: 'tc-a', text: 'first' }),
          commentInput({ id: 'comment-a-again', externalId: 'tc-a', text: 'last wins' }),
        ],
        tx,
      ),
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.id).toBe('comment-a-again');
    expect(records[0]?.text).toBe('last wins');

    expect(() =>
      handle.db.transaction((tx) => {
        repository.upsertMany([commentInput({ id: 'comment-tx', externalId: 'tc-tx' })], tx);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(repository.listByPost('post-1').map((comment) => comment.id)).toEqual([
      'comment-a-again',
    ]);
  });

  it('returns an empty list for an empty batch', () => {
    expect(repository.upsertMany([])).toEqual([]);
  });
});
