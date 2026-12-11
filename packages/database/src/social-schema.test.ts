import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from './client.ts';

type Handle = ReturnType<typeof createDatabase>;

let handle: Handle;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
});

afterEach(() => {
  handle.close();
});

const POST_DEFAULTS = {
  kind: 'video',
  url: 'https://example.com/post/1',
  firstSeenAt: '2026-12-12T00:00:00.000Z',
  lastSeenAt: '2026-12-12T00:00:00.000Z',
};

function insertPost(overrides: Record<string, unknown> = {}) {
  const row = {
    id: 'post-1',
    platform: 'tiktok',
    externalId: 'ext-1',
    ...POST_DEFAULTS,
    ...overrides,
  };
  handle.sqlite
    .prepare(
      `INSERT INTO social_posts
        (id, platform, external_id, kind, url, title, text, first_seen_at, last_seen_at)
       VALUES (@id, @platform, @externalId, @kind, @url, @title, @text, @firstSeenAt, @lastSeenAt)`,
    )
    .run({ title: null, text: null, ...row });
  return row.id as string;
}

function insertComment(overrides: Record<string, unknown> = {}) {
  const row = {
    id: 'comment-1',
    postId: 'post-1',
    platform: 'tiktok',
    externalId: 'comment-ext-1',
    collectedAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
  handle.sqlite
    .prepare(
      `INSERT INTO social_comments (id, post_id, platform, external_id, text, collected_at)
       VALUES (@id, @postId, @platform, @externalId, @text, @collectedAt)`,
    )
    .run({ text: null, ...row });
  return row.id as string;
}

function searchFts(table: 'social_post_fts' | 'social_comment_fts', query: string) {
  return handle.sqlite.prepare(`SELECT rowid FROM ${table} WHERE ${table} MATCH ?`).all(query) as {
    rowid: number;
  }[];
}

describe('social schema migrations', () => {
  it('creates the seven v1 tables and both FTS indexes', () => {
    const names = handle.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);

    for (const table of [
      'social_ingest_runs',
      'social_posts',
      'social_post_metrics',
      'social_comments',
      'social_trend_points',
      'social_post_listings',
      'social_signals',
    ]) {
      expect(names, table).toContain(table);
    }
    expect(names).toContain('social_post_fts');
    expect(names).toContain('social_comment_fts');
    expect(names).not.toContain('social_fts');
    expect(names).not.toContain('social_sources');
    expect(names).not.toContain('social_authors');
    expect(names).not.toContain('social_terms');
  });

  it('runs the migrations a second time without duplicating them', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'social-schema-'));
    const path = join(directory, 'db.sqlite');
    try {
      const first = createDatabase({ path, runMigrations: true });
      const applied = first.sqlite
        .prepare('SELECT count(*) AS count FROM __drizzle_migrations')
        .get() as { count: number };
      first.close();

      const second = createDatabase({ path, runMigrations: true });
      try {
        const reapplied = second.sqlite
          .prepare('SELECT count(*) AS count FROM __drizzle_migrations')
          .get() as { count: number };
        expect(reapplied.count).toBe(applied.count);
        expect(applied.count).toBeGreaterThan(0);
      } finally {
        second.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('social schema constraints', () => {
  it('enforces unique (platform, external_id) on posts', () => {
    insertPost();
    expect(() => insertPost({ id: 'post-2' })).toThrow();
    expect(() => insertPost({ id: 'post-2', platform: 'pinterest' })).not.toThrow();
  });

  it('enforces unique (platform, external_id) on comments', () => {
    insertPost();
    insertComment();
    expect(() => insertComment({ id: 'comment-2' })).toThrow();
  });

  it('enforces unique (post_id, observed_at) on metrics', () => {
    insertPost();
    const statement = handle.sqlite.prepare(
      `INSERT INTO social_post_metrics
        (id, post_id, observed_at, collected_at, source_run_id)
       VALUES (?, ?, ?, ?, ?)`,
    );
    statement.run(
      'metric-1',
      'post-1',
      '2026-12-12T00:00:00.000Z',
      '2026-12-12T00:00:00.000Z',
      'run-1',
    );
    expect(() =>
      statement.run(
        'metric-2',
        'post-1',
        '2026-12-12T00:00:00.000Z',
        '2026-12-12T01:00:00.000Z',
        'run-1',
      ),
    ).toThrow();
  });

  it('enforces the trend point identity and post↔listing primary key', () => {
    const trend = handle.sqlite.prepare(
      `INSERT INTO social_trend_points
        (id, platform, provider, term, term_kind, observed_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    trend.run(
      'trend-1',
      'tiktok',
      'apify',
      'homedecor',
      'hashtag',
      '2026-12-12',
      '2026-12-12T00:00:00.000Z',
    );
    expect(() =>
      trend.run(
        'trend-2',
        'tiktok',
        'apify',
        'homedecor',
        'hashtag',
        '2026-12-12',
        '2026-12-12T00:00:00.000Z',
      ),
    ).toThrow();

    insertPost();
    const link = handle.sqlite.prepare(
      `INSERT INTO social_post_listings
        (post_id, listing_id, mention_type, method, confidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    link.run('post-1', 'listing-1', 'product_link', 'url', 0.9, '2026-12-12T00:00:00.000Z');
    expect(() =>
      link.run('post-1', 'listing-1', 'brand', 'fuzzy', 0.4, '2026-12-12T00:00:00.000Z'),
    ).toThrow();
  });

  it('keeps a missing signal score as NULL rather than 0', () => {
    handle.sqlite
      .prepare(
        `INSERT INTO social_signals
          (id, subject_type, subject_id, signal_type, confidence, sample_size,
           window_from, window_to, methodology, version, computed_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'signal-1',
        'listing',
        'listing-1',
        'demand',
        0.5,
        3,
        '2026-12-01T00:00:00.000Z',
        '2026-12-12T00:00:00.000Z',
        'engagement-rate',
        'social-signal-v1',
        '2026-12-12T00:00:00.000Z',
        '2026-12-12T00:00:00.000Z',
      );

    const row = handle.sqlite
      .prepare('SELECT score FROM social_signals WHERE id = ?')
      .get('signal-1') as { score: number | null };
    expect(row.score).toBeNull();
  });
});

describe('social FTS', () => {
  it('indexes post titles and text on insert', () => {
    insertPost({ title: 'Cozy desk setup', text: 'Warm lighting and a walnut organizer' });

    expect(searchFts('social_post_fts', 'cozy')).toHaveLength(1);
    expect(searchFts('social_post_fts', 'walnut')).toHaveLength(1);
    expect(searchFts('social_post_fts', 'missing')).toHaveLength(0);
  });

  it('indexes comment text on insert', () => {
    insertPost();
    insertComment({ text: 'Where did you buy that lamp?' });

    expect(searchFts('social_comment_fts', 'lamp')).toHaveLength(1);
    expect(searchFts('social_comment_fts', 'cozy')).toHaveLength(0);
  });

  it('keeps the post index in sync on update and delete', () => {
    insertPost({ title: 'Cozy desk setup', text: 'Warm lighting' });

    handle.sqlite
      .prepare('UPDATE social_posts SET title = ?, text = ? WHERE id = ?')
      .run('Minimal desk setup', 'Clean white shelving', 'post-1');
    expect(searchFts('social_post_fts', 'cozy')).toHaveLength(0);
    expect(searchFts('social_post_fts', 'shelving')).toHaveLength(1);

    handle.sqlite.prepare('DELETE FROM social_posts WHERE id = ?').run('post-1');
    expect(searchFts('social_post_fts', 'shelving')).toHaveLength(0);
  });

  it('keeps the comment index in sync on update and delete', () => {
    insertPost();
    insertComment({ text: 'Lamp source please' });

    handle.sqlite
      .prepare('UPDATE social_comments SET text = ? WHERE id = ?')
      .run('Rug source please', 'comment-1');
    expect(searchFts('social_comment_fts', 'lamp')).toHaveLength(0);
    expect(searchFts('social_comment_fts', 'rug')).toHaveLength(1);

    handle.sqlite.prepare('DELETE FROM social_comments WHERE id = ?').run('comment-1');
    expect(searchFts('social_comment_fts', 'rug')).toHaveLength(0);
  });
});
