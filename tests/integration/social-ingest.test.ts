import { readFileSync } from 'node:fs';

import { SocialIngestService } from '@product-scout/core';
import {
  EvidenceRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostRepository,
  SocialSignalRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../fixtures/database/seed.ts';

const NOW = '2026-12-12T00:00:00.000Z';
const FIXTURES = new URL('../fixtures/social/zeeschuimer/', import.meta.url);

function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), 'utf8');
}

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

let handle: DatabaseHandle;

beforeEach(() => {
  handle = createTestDatabase();
});

afterEach(() => {
  handle.close();
});

function createService(createId: () => string = createIds('run')): SocialIngestService {
  return new SocialIngestService({
    database: handle,
    now: () => new Date(NOW),
    createId,
  });
}

describe('social ingest integration', () => {
  it('imports a TikTok export into posts, metric snapshots and evidence', async () => {
    const service = createService();
    const posts = new SocialPostRepository(handle.db);
    const metrics = new SocialMetricRepository(handle.db);
    const evidence = new EvidenceRepository(handle.db);
    const runs = new SocialIngestRunRepository(handle.db);

    const result = await service.importZeeschuimer({
      ndjson: fixture('tiktok.ndjson'),
      query: '#ceramics',
      runId: 'run-tiktok',
    });

    expect(result.status).toBe('completed');
    expect(result.recordCount).toBe(3);
    expect(result.importedCount).toBe(2);
    expect(result.updatedCount).toBe(1);
    expect(result.skippedCount).toBe(0);
    expect(result.errors).toEqual([]);

    const stored = posts.listByPlatform('tiktok');
    expect(stored).toHaveLength(2);
    expect(stored.every((post) => post.platform === 'tiktok')).toBe(true);
    expect(stored.every((post) => post.text === undefined || typeof post.text === 'string')).toBe(
      true,
    );

    const mug = posts.findByPlatformExternalId('tiktok', '7300000000000000001');
    expect(mug).toBeDefined();
    if (mug === undefined) {
      return;
    }
    // The duplicate observation appends a second snapshot, never a second post.
    const snapshots = metrics.listForPost(mug.id);
    expect(snapshots).toHaveLength(2);
    expect(snapshots.every((snapshot) => snapshot.evidenceId !== undefined)).toBe(true);
    expect(mug.authorHandle).toBe('demo_ceramics_studio');
    expect(mug.attributes?.['productLinks']).toEqual([
      'https://shop.example.test/products/ceramic-mug',
    ]);

    // Full-text search reads the post FTS index, not a LIKE scan.
    const hits = posts.search('ceramic');
    expect(hits.map((post) => post.externalId)).toContain('7300000000000000001');

    const urlEvidence = evidence.listBySource('user_provided', 'tiktok:7300000000000000001');
    expect(urlEvidence.some((row) => row.fieldPath === 'url')).toBe(true);
    expect(urlEvidence.some((row) => row.fieldPath === 'metrics')).toBe(true);
    expect(urlEvidence.every((row) => row.methodology === 'zeeschuimer-ndjson-v1')).toBe(true);

    const run = runs.findById('run-tiktok');
    expect(run?.status).toBe('completed');
    expect(run?.accessMethod).toBe('user-assisted');
    expect(run?.provider).toBe('zeeschuimer');
    expect(run?.fileHash).toMatch(/^[a-f0-9]{64}$/u);
    expect(run?.platforms).toEqual(['tiktok']);
  });

  it('replays the same export without duplicating posts, metrics or evidence', async () => {
    const createId = createIds('run');
    const service = createService(createId);
    const posts = new SocialPostRepository(handle.db);
    const metrics = new SocialMetricRepository(handle.db);
    const evidence = new EvidenceRepository(handle.db);

    const first = await service.importZeeschuimer({ ndjson: fixture('tiktok.ndjson') });
    expect(first.status).toBe('completed');
    const postCount = posts.listByPlatform('tiktok').length;
    const metricCount = posts
      .listByPlatform('tiktok')
      .reduce((total, post) => total + metrics.listForPost(post.id).length, 0);
    const evidenceCount = evidence.listBySource(
      'user_provided',
      'tiktok:7300000000000000001',
    ).length;

    const second = await service.importZeeschuimer({ ndjson: fixture('tiktok.ndjson') });
    expect(second.status).toBe('completed');
    expect(second.importedCount).toBe(0);
    expect(second.updatedCount).toBe(0);
    expect(second.skippedCount).toBe(3);

    expect(posts.listByPlatform('tiktok')).toHaveLength(postCount);
    expect(
      posts
        .listByPlatform('tiktok')
        .reduce((total, post) => total + metrics.listForPost(post.id).length, 0),
    ).toBe(metricCount);
    expect(evidence.listBySource('user_provided', 'tiktok:7300000000000000001')).toHaveLength(
      evidenceCount,
    );
  });

  it('reports malformed lines as a partial run and keeps the valid record', async () => {
    const service = createService();
    const posts = new SocialPostRepository(handle.db);
    const runs = new SocialIngestRunRepository(handle.db);

    const result = await service.importZeeschuimer({
      ndjson: fixture('malformed.ndjson'),
      runId: 'run-malformed',
    });

    expect(result.status).toBe('partial');
    expect(result.recordCount).toBe(5);
    expect(result.importedCount).toBe(1);
    expect(result.errorCount).toBe(4);
    expect(result.errors.map((error) => error.code).sort()).toEqual([
      'INVALID_JSON',
      'MISSING_EXTERNAL_ID',
      'MISSING_IMPORT_META',
      'UNKNOWN_PLATFORM',
    ]);
    expect(posts.listByPlatform('tiktok').map((post) => post.externalId)).toEqual([
      '7300000000000000009',
    ]);

    const run = runs.findById('run-malformed');
    expect(run?.status).toBe('partial');
    expect(run?.errorCount).toBe(4);
  });

  it('stores only evidence-backed, platform-scoped signals', async () => {
    const service = createService();
    const signals = new SocialSignalRepository(handle.db);
    const evidence = new EvidenceRepository(handle.db);

    const result = await service.importZeeschuimer({
      ndjson: fixture('tiktok.ndjson'),
      runId: 'run-tiktok-signals',
      subject: { type: 'niche', id: 'niche-ceramic-mugs' },
    });

    expect(result.signals.length).toBeGreaterThan(0);
    expect(result.signals.every((signal) => signal.platform === 'tiktok')).toBe(true);
    expect(result.signals.every((signal) => signal.evidenceIds.length > 0)).toBe(true);

    // Two posts are below the default ten-post threshold: the signal exists but
    // its score stays absent instead of being invented.
    const stored = signals.listLatestForSubject('niche', 'niche-ceramic-mugs');
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((signal) => signal.score === undefined)).toBe(true);
    const evidenceIds = stored.flatMap((signal) => signal.evidenceIds);
    expect(evidenceIds.length).toBeGreaterThan(0);
    expect(evidence.findByIds(evidenceIds)).toHaveLength(new Set(evidenceIds).size);

    // A second platform is scored independently; no signal pools the counters.
    const instagram = await service.importZeeschuimer({
      ndjson: fixture('instagram.ndjson'),
      runId: 'run-instagram-signals',
      subject: { type: 'niche', id: 'niche-ceramic-mugs' },
    });
    expect(instagram.signals.every((signal) => signal.platform === 'instagram')).toBe(true);

    const latest = signals.listLatestForSubject('niche', 'niche-ceramic-mugs');
    expect(new Set(latest.map((signal) => signal.platform))).toEqual(
      new Set(['tiktok', 'instagram']),
    );
  });

  it('fails an empty import instead of reporting a hollow success', async () => {
    const service = createService();

    const result = await service.importZeeschuimer({
      ndjson: '\n\n',
      runId: 'run-empty',
    });

    expect(result.status).toBe('failed');
    expect(result.recordCount).toBe(0);
    expect(result.importedCount).toBe(0);
    expect(result.errors.some((error) => error.code === 'NO_RECORDS')).toBe(true);
  });
});
