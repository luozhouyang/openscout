import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import {
  SOCIAL_INGEST_RUN_POST_ID_LIMIT,
  SocialIngestRunRepository,
  type CreateSocialIngestRunInput,
} from './social-ingest-run-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: SocialIngestRunRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new SocialIngestRunRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

function runInput(overrides: Partial<CreateSocialIngestRunInput> = {}): CreateSocialIngestRunInput {
  return {
    id: 'run-1',
    kind: 'user-assisted',
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    platforms: ['tiktok'],
    filePath: 'captures/tiktok.ndjson',
    fileHash: 'abc123',
    createdAt: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

describe('SocialIngestRunRepository', () => {
  it('creates a run with schema defaults and a pending status', () => {
    const record = repository.create(runInput());

    expect(record).toEqual({
      id: 'run-1',
      kind: 'user-assisted',
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      platforms: ['tiktok'],
      windowDeclared: false,
      status: 'pending',
      filePath: 'captures/tiktok.ndjson',
      fileHash: 'abc123',
      recordCount: 0,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      errorCount: 0,
      postCount: 0,
      commentCount: 0,
      postIds: [],
      batchIds: [],
      cost: {},
      warnings: [],
      errors: [],
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    expect(repository.findById('run-1')).toEqual(record);
    expect(repository.findById('missing')).toBeUndefined();
  });

  it('updates counters and status without touching unreported fields', () => {
    repository.create(runInput());
    const updated = repository.update('run-1', {
      status: 'running',
      recordCount: 10,
      importedCount: 7,
      skippedCount: 2,
      errorCount: 1,
      warnings: [{ code: 'missing_field' }],
    });

    expect(updated).toMatchObject({
      status: 'running',
      recordCount: 10,
      importedCount: 7,
      updatedCount: 0,
      skippedCount: 2,
      errorCount: 1,
      warnings: [{ code: 'missing_field' }],
      errors: [],
      cost: {},
    });
    expect(updated?.completedAt).toBeUndefined();

    expect(repository.update('missing', { status: 'failed' })).toBeUndefined();
    expect(repository.update('run-1', {})).toEqual(updated);
  });

  it('completes a run with a terminal status and a completion timestamp', () => {
    repository.create(runInput());
    const completed = repository.complete('run-1', {
      status: 'partial',
      completedAt: '2026-12-02T03:00:00.000Z',
      importedCount: 6,
      errorCount: 4,
      errors: [{ code: 'bad_line', line: 12 }],
    });

    expect(completed).toMatchObject({
      status: 'partial',
      completedAt: '2026-12-02T03:00:00.000Z',
      importedCount: 6,
      errorCount: 4,
      errors: [{ code: 'bad_line', line: 12 }],
    });

    repository.create(runInput({ id: 'run-2' }));
    const autoCompleted = repository.complete('run-2', { status: 'completed' });
    expect(autoCompleted?.status).toBe('completed');
    expect(typeof autoCompleted?.completedAt).toBe('string');
  });

  it('lists runs newest created first with deterministic filters and limit', () => {
    repository.create(runInput({ id: 'run-b', createdAt: '2026-12-03T00:00:00.000Z' }));
    repository.create(runInput({ id: 'run-a', createdAt: '2026-12-03T00:00:00.000Z' }));
    repository.create(
      runInput({
        id: 'run-api',
        kind: 'api',
        provider: 'official',
        createdAt: '2026-12-04T00:00:00.000Z',
      }),
    );
    repository.update('run-a', { status: 'completed' });

    expect(repository.list().map((run) => run.id)).toEqual(['run-api', 'run-a', 'run-b']);
    expect(repository.list({ provider: 'chrome-extension' })).toHaveLength(2);
    expect(repository.list({ kind: 'api' }).map((run) => run.id)).toEqual(['run-api']);
    expect(repository.list({ status: 'completed' }).map((run) => run.id)).toEqual(['run-a']);
    expect(repository.list({ limit: 2 }).map((run) => run.id)).toEqual(['run-api', 'run-a']);
  });

  it('roundtrips a declared window as a boolean', () => {
    const created = repository.create(runInput({ windowDeclared: true }));

    expect(created.windowDeclared).toBe(true);
    expect(repository.findById('run-1')?.windowDeclared).toBe(true);

    expect(repository.update('run-1', { windowDeclared: false })?.windowDeclared).toBe(false);
    expect(repository.findById('run-1')?.windowDeclared).toBe(false);
  });

  it('updates one window bound without touching the other', () => {
    const created = repository.create(
      runInput({
        windowFrom: '2026-12-01T00:00:00.000Z',
        windowTo: '2026-12-02T00:00:00.000Z',
      }),
    );
    expect(created.windowFrom).toBe('2026-12-01T00:00:00.000Z');
    expect(created.windowTo).toBe('2026-12-02T00:00:00.000Z');

    const updated = repository.update('run-1', { windowTo: '2026-12-03T00:00:00.000Z' });
    expect(updated?.windowFrom).toBe('2026-12-01T00:00:00.000Z');
    expect(updated?.windowTo).toBe('2026-12-03T00:00:00.000Z');
    expect(repository.findById('run-1')).toEqual(updated);
  });

  it('keeps at most the newest 1,000 batch ids', () => {
    repository.create(runInput());
    const ids = Array.from({ length: 1_005 }, (_, index) => `batch-${index}`);
    const updated = repository.update('run-1', { batchIds: ids });

    expect(updated?.batchIds).toHaveLength(1_000);
    expect(updated?.batchIds[0]).toBe('batch-5');
    expect(updated?.batchIds.at(-1)).toBe('batch-1004');
  });

  it('keeps at most the newest 5,000 post ids on create and update', () => {
    const ids = Array.from(
      { length: SOCIAL_INGEST_RUN_POST_ID_LIMIT + 5 },
      (_, index) => `post-${index}`,
    );

    const created = repository.create(runInput({ postIds: ids }));
    expect(created.postIds).toHaveLength(SOCIAL_INGEST_RUN_POST_ID_LIMIT);
    expect(created.postIds[0]).toBe('post-5');
    expect(created.postIds.at(-1)).toBe(`post-${SOCIAL_INGEST_RUN_POST_ID_LIMIT + 4}`);

    repository.create(runInput({ id: 'run-2' }));
    const updated = repository.update('run-2', { postIds: ids });
    expect(updated?.postIds).toHaveLength(SOCIAL_INGEST_RUN_POST_ID_LIMIT);
    expect(updated?.postIds[0]).toBe('post-5');
    expect(updated?.postIds.at(-1)).toBe(`post-${SOCIAL_INGEST_RUN_POST_ID_LIMIT + 4}`);
  });

  it('returns empty results on an empty database', () => {
    expect(repository.list()).toEqual([]);
  });
});
