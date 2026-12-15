import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDatabase } from '../client.ts';
import { TrackingRepository } from './tracking-repository.ts';

let handle: ReturnType<typeof createDatabase>;
let repository: TrackingRepository;

beforeEach(() => {
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  repository = new TrackingRepository(handle.db);
});

afterEach(() => {
  handle.close();
});

describe('TrackingRepository', () => {
  it('defaults cadence to manual and merges partial patches without clobbering fields', () => {
    const first = repository.upsert({ productId: 'p1', lastRefreshStatus: 'waiting_for_browser' });
    expect(first).toMatchObject({
      productId: 'p1',
      cadence: 'manual',
      lastRefreshStatus: 'waiting_for_browser',
    });

    const second = repository.upsert({
      productId: 'p1',
      cadence: 'daily',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
    expect(second.cadence).toBe('daily');
    expect(second.lastRefreshStatus).toBe('waiting_for_browser');
    expect(second.nextRefreshAt).toBe('2026-12-16T00:00:00.000Z');

    const cleared = repository.upsert({
      productId: 'p1',
      cadence: 'manual',
      nextRefreshAt: null,
      lastRefreshError: null,
    });
    expect(cleared.cadence).toBe('manual');
    expect(cleared.nextRefreshAt).toBeUndefined();
    expect(cleared.lastRefreshError).toBeUndefined();
  });

  it('lists only due auto-cadence rows and running rows separately', () => {
    repository.upsert({
      productId: 'manual',
      cadence: 'manual',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
    });
    repository.upsert({
      productId: 'future',
      cadence: 'daily',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
    repository.upsert({
      productId: 'due',
      cadence: 'daily',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
    });
    repository.upsert({
      productId: 'running',
      cadence: 'daily',
      nextRefreshAt: '2026-12-15T00:00:00.000Z',
      lastRefreshStatus: 'running',
    });

    expect(repository.listDue('2026-12-15T12:00:00.000Z').map((row) => row.productId)).toEqual([
      'due',
    ]);
    expect(repository.listRunning().map((row) => row.productId)).toEqual(['running']);
  });

  it('persists primaryListingId and handles lifecycle transitions without stale cadence', () => {
    const tracked = repository.ensureTracked('p1', '2026-12-01T00:00:00.000Z');
    expect(tracked).toMatchObject({
      productId: 'p1',
      cadence: 'manual',
      startedAt: '2026-12-01T00:00:00.000Z',
    });
    // ensureTracked does not overwrite an existing row
    repository.upsert({
      productId: 'p1',
      cadence: 'daily',
      primaryListingId: 'l1',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
    expect(repository.ensureTracked('p1', '2026-12-02T00:00:00.000Z')).toMatchObject({
      cadence: 'daily',
      primaryListingId: 'l1',
      startedAt: '2026-12-01T00:00:00.000Z',
    });

    repository.resetForUntracked('p1');
    expect(repository.find('p1')).toMatchObject({ cadence: 'manual' });
    expect(repository.find('p1')?.nextRefreshAt).toBeUndefined();
    expect(repository.find('p1')?.primaryListingId).toBeUndefined();
    expect(repository.find('p1')?.startedAt).toBeUndefined();
    expect(repository.find('p1')?.lastRefreshStatus).toBeUndefined();
    expect(repository.ensureTracked('p1', '2026-12-05T00:00:00.000Z')).toMatchObject({
      cadence: 'manual',
      startedAt: '2026-12-05T00:00:00.000Z',
    });
  });

  it('merges tracking settings on product merge, preferring non-manual cadence and cleaning source rows', () => {
    repository.upsert({
      productId: 'target',
      cadence: 'manual',
      startedAt: '2026-12-01T00:00:00.000Z',
    });
    repository.upsert({
      productId: 'source',
      cadence: 'daily',
      primaryListingId: 'l2',
      startedAt: '2026-12-02T00:00:00.000Z',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });

    repository.mergeSettings('target', ['source']);

    expect(repository.find('source')).toBeUndefined();
    expect(repository.find('target')).toMatchObject({
      cadence: 'daily',
      primaryListingId: 'l2',
      startedAt: '2026-12-01T00:00:00.000Z',
      nextRefreshAt: '2026-12-16T00:00:00.000Z',
    });
  });
});
