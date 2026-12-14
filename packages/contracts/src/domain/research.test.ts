import { describe, expect, it } from 'vitest';

import { ResearchTaskInputSchema, ResearchTaskSchema } from './research.ts';

describe('research task input contract', () => {
  it('accepts a valid link input', () => {
    const parsed = ResearchTaskInputSchema.parse({
      goal: 'https://www.etsy.com/listing/1',
      platforms: ['etsy'],
      mode: 'link',
      url: 'https://www.etsy.com/listing/1',
    });

    expect(parsed.mode).toBe('link');
    expect(parsed.url).toBe('https://www.etsy.com/listing/1');
  });

  it('rejects a link input without a url', () => {
    const result = ResearchTaskInputSchema.safeParse({
      goal: 'https://www.etsy.com/listing/1',
      platforms: ['etsy'],
      mode: 'link',
    });

    expect(result.success).toBe(false);
  });

  it('rejects a link input with multiple platforms', () => {
    const result = ResearchTaskInputSchema.safeParse({
      goal: 'https://www.etsy.com/listing/1',
      platforms: ['etsy', 'temu'],
      mode: 'link',
      url: 'https://www.etsy.com/listing/1',
    });

    expect(result.success).toBe(false);
  });

  it('accepts a reviews input with one platform and its url', () => {
    const parsed = ResearchTaskInputSchema.parse({
      goal: 'Linen tote reviews',
      platforms: ['etsy'],
      mode: 'reviews',
      url: 'https://www.etsy.com/listing/1',
    });

    expect(parsed.mode).toBe('reviews');
  });

  it('rejects a reviews input without a url', () => {
    const result = ResearchTaskInputSchema.safeParse({
      goal: 'Linen tote reviews',
      platforms: ['etsy'],
      mode: 'reviews',
    });

    expect(result.success).toBe(false);
  });

  it('accepts a target market on a search input', () => {
    const parsed = ResearchTaskInputSchema.parse({
      goal: 'wall art',
      platforms: ['etsy'],
      mode: 'search',
      marketId: 'US',
    });

    expect(parsed.marketId).toBe('US');
  });

  it('still parses a persisted search task without mode or url', () => {
    const task = ResearchTaskSchema.parse({
      id: 'task-1',
      name: 'wall art',
      status: 'pending',
      input: { goal: 'wall art', platforms: ['etsy'] },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-07T00:00:00.000Z',
    });

    expect(task.input.mode).toBeUndefined();
    expect(task.input.url).toBeUndefined();
  });
});
