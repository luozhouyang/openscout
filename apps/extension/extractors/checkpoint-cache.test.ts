import { describe, expect, it } from 'vitest';

import { CheckpointCache } from './checkpoint-cache';

describe('CheckpointCache', () => {
  it('returns the cached batch for a replayed checkpoint', () => {
    const cache = new CheckpointCache<string>(2);
    cache.set('scroll:1', 'batch-1');
    cache.set('scroll:2', 'batch-2');

    expect(cache.get('scroll:1')).toBe('batch-1');
    expect(cache.get('scroll:2')).toBe('batch-2');
    expect(cache.get('scroll:1')).toBe('batch-1');
    expect(cache.size).toBe(2);
  });

  it('evicts the oldest entries beyond the bound', () => {
    const cache = new CheckpointCache<string>(2);
    cache.set('scroll:1', 'batch-1');
    cache.set('scroll:2', 'batch-2');
    cache.set('scroll:3', 'batch-3');

    expect(cache.get('scroll:1')).toBeUndefined();
    expect(cache.get('scroll:2')).toBe('batch-2');
    expect(cache.get('scroll:3')).toBe('batch-3');
    expect(cache.size).toBe(2);
  });

  it('rejects a non-positive limit', () => {
    expect(() => new CheckpointCache<string>(0)).toThrowError(/positive integer/u);
  });
});
