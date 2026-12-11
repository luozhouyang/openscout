import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExtractionResult } from '../adapters/base/adapter';
import { SessionCollector } from './session-collector';

interface Raw {
  platform: string;
  externalId: string;
}

function raw(id: string): Raw {
  return { platform: 'etsy', externalId: id };
}

function extraction(data: Raw[]): ExtractionResult<Raw> {
  return {
    data,
    sourceUrl: 'https://www.etsy.com/search?q=mug',
    extractedAt: '2026-12-11T00:00:00.000Z',
    completeness: 1,
    warnings: [],
  };
}

function keyOf(record: Raw): string {
  return `${record.platform}:${record.externalId}`;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('SessionCollector', () => {
  it('emits only new records and stops cleanly', async () => {
    const batches: Raw[][] = [];
    const extract = vi
      .fn<() => Promise<ExtractionResult<Raw>>>()
      .mockResolvedValueOnce(extraction([raw('a'), raw('b')]))
      .mockResolvedValueOnce(extraction([raw('b'), raw('c')]));
    const collector = new SessionCollector<Raw>({
      document,
      extract,
      keyOf,
      onBatch: (records) => batches.push(records),
      debounceMs: 0,
    });

    collector.start();
    await collector.collectNow();
    await collector.collectNow();
    collector.stop();

    expect(batches).toEqual([[raw('a'), raw('b')], [raw('c')]]);
    expect(collector.count).toBe(3);
  });

  it('keeps the seen set across pause and resume', async () => {
    const batches: Raw[][] = [];
    const extract = vi
      .fn<() => Promise<ExtractionResult<Raw>>>()
      .mockResolvedValue(extraction([raw('a'), raw('b')]));
    const collector = new SessionCollector<Raw>({
      document,
      extract,
      keyOf,
      onBatch: (records) => batches.push(records),
      debounceMs: 0,
    });

    collector.start();
    await collector.collectNow();
    collector.pause();
    await collector.collectNow();
    expect(batches).toEqual([[raw('a'), raw('b')]]);

    collector.resume();
    await collector.collectNow();
    expect(batches).toHaveLength(1);
    expect(collector.count).toBe(2);

    collector.stop();
    await collector.collectNow();
    expect(collector.active).toBe(false);
  });

  it('splits one extraction into envelope-sized batches', async () => {
    const batches: Raw[][] = [];
    const data = Array.from({ length: 205 }, (_, index) => raw(String(index)));
    const collector = new SessionCollector<Raw>({
      document,
      extract: vi.fn().mockResolvedValue(extraction(data)),
      keyOf,
      onBatch: (records) => batches.push(records),
      debounceMs: 0,
    });

    await collector.collectNow();

    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 5]);
    expect(collector.count).toBe(205);
  });

  it('observes the results container and re-extracts after a mutation', async () => {
    vi.useFakeTimers();
    const target = document.createElement('div');
    document.body.append(target);
    const batches: Raw[][] = [];
    const extract = vi
      .fn<() => Promise<ExtractionResult<Raw>>>()
      .mockResolvedValueOnce(extraction([raw('a')]))
      .mockResolvedValueOnce(extraction([raw('a'), raw('b')]));
    const collector = new SessionCollector<Raw>({
      document,
      target,
      extract,
      keyOf,
      onBatch: (records) => batches.push(records),
      debounceMs: 10,
    });

    collector.start();
    await vi.advanceTimersByTimeAsync(20);
    expect(batches).toEqual([[raw('a')]]);

    target.append(document.createElement('span'));
    await vi.advanceTimersByTimeAsync(20);

    expect(batches).toEqual([[raw('a')], [raw('b')]]);
    collector.stop();
    target.remove();
  });

  it('skips records without a stable platform + externalId identity', async () => {
    const batches: Raw[][] = [];
    const collector = new SessionCollector<Raw>({
      document,
      extract: vi
        .fn()
        .mockResolvedValue(extraction([raw('a'), { platform: 'etsy', externalId: '' }])),
      keyOf: (record) => (record.externalId.length === 0 ? undefined : keyOf(record)),
      onBatch: (records) => batches.push(records),
      debounceMs: 0,
    });

    await collector.collectNow();
    await collector.collectNow();

    expect(batches).toEqual([[raw('a')]]);
    expect(collector.count).toBe(1);
  });

  it('reports adapter failures without stopping the session', async () => {
    const errors: unknown[] = [];
    const batches: Raw[][] = [];
    const collector = new SessionCollector<Raw>({
      document,
      extract: vi
        .fn()
        .mockRejectedValueOnce(new Error('page not ready'))
        .mockResolvedValueOnce(extraction([raw('a')])),
      keyOf,
      onBatch: (records) => batches.push(records),
      onError: (error) => errors.push(error),
      debounceMs: 1_000,
    });

    collector.start();
    await collector.collectNow();
    expect(errors).toHaveLength(1);
    expect(collector.active).toBe(true);

    await collector.collectNow();
    expect(batches).toEqual([[raw('a')]]);
    collector.stop();
  });
});
