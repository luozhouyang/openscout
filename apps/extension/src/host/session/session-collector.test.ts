import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExtractionResult } from '@product-scout/contracts';
import { SessionCollector } from './session-collector.ts';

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

  it('fires within maxWait even when mutations keep resetting the debounce', async () => {
    vi.useFakeTimers();
    const target = document.createElement('div');
    document.body.append(target);
    const extract = vi.fn().mockResolvedValue(extraction([raw('a')]));
    const collector = new SessionCollector<Raw>({
      document,
      target,
      extract,
      keyOf,
      onBatch: vi.fn(),
      debounceMs: 1_000,
      maxWaitMs: 3_000,
    });

    collector.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(extract).toHaveBeenCalledTimes(1);

    for (let step = 0; step < 7; step += 1) {
      target.append(document.createElement('span'));
      await vi.advanceTimersByTimeAsync(500);
    }

    expect(extract).toHaveBeenCalledTimes(2);
    collector.stop();
    target.remove();
  });

  it('waits for the known container instead of observing the body', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    const batches: Raw[][] = [];
    const extract = vi.fn().mockResolvedValue(extraction([raw('a')]));
    const collector = new SessionCollector<Raw>({
      document,
      resolveTarget: () => (container.isConnected ? container : null),
      extract,
      keyOf,
      onBatch: (records) => batches.push(records),
      debounceMs: 10,
      targetRetryMs: 50,
    });

    collector.start();
    await vi.advanceTimersByTimeAsync(20);
    // The initial extraction still captures already-rendered cards.
    expect(extract).toHaveBeenCalledTimes(1);

    document.body.append(container);
    await vi.advanceTimersByTimeAsync(60);
    container.append(document.createElement('span'));
    await vi.advanceTimersByTimeAsync(20);

    expect(extract).toHaveBeenCalledTimes(2);
    collector.stop();
    container.remove();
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
