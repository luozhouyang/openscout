import type { Opportunity, ResearchTask } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { createDashboardService } from './dashboard-service.ts';

const task = (id: string, createdAt: string): ResearchTask => ({
  id,
  name: id,
  status: 'completed',
  input: { goal: id, platforms: ['etsy'] },
  platforms: ['etsy'],
  progress: 1,
  createdAt,
});

const opportunity = (id: string, score: number | undefined, createdAt: string): Opportunity => ({
  id,
  name: id,
  targetMarkets: ['US'],
  platforms: ['etsy'],
  status: 'candidate',
  ...(score === undefined ? {} : { score }),
  createdAt,
});

describe('createDashboardService', () => {
  it('aggregates local counts and limits recent/top lists deterministically', async () => {
    const service = createDashboardService({
      platforms: { list: () => [{}, {}] },
      listings: { list: () => [{}, {}, {}] },
      sellers: { list: () => [{}] },
      reviews: { count: () => 7 },
      opportunities: {
        list: () => [
          opportunity('low', 20, '2026-12-03T00:00:00.000Z'),
          opportunity('high', 80, '2026-12-01T00:00:00.000Z'),
          opportunity('none', undefined, '2026-12-04T00:00:00.000Z'),
          opportunity('mid', 50, '2026-12-02T00:00:00.000Z'),
          opportunity('mid2', 50, '2026-12-05T00:00:00.000Z'),
          opportunity('older', 10, '2026-11-01T00:00:00.000Z'),
        ],
      },
      research: {
        listTasks: () =>
          Array.from({ length: 7 }, (_, i) => task(`t${i}`, `2026-12-0${i + 1}T00:00:00.000Z`)),
      },
    });

    const summary = await service.getSummary();

    expect(summary.available).toBe(true);
    expect(summary.counts).toMatchObject({
      platforms: 2,
      listings: 3,
      sellers: 1,
      reviews: 7,
      opportunities: 6,
      researchTasks: 7,
    });
    expect(summary.topOpportunities.map((item) => item.id)).toEqual([
      'high',
      'mid2',
      'mid',
      'low',
      'older',
    ]);
    expect(summary.newOpportunities?.map((item) => item.id)).toEqual([
      'mid2',
      'none',
      'low',
      'mid',
      'high',
    ]);
    expect(summary.recentTasks).toHaveLength(5);
    expect(summary.recentTasks[0]?.id).toBe('t6');
    expect(summary.recentTasks.map((item) => item.id)).toEqual(['t6', 't5', 't4', 't3', 't2']);
    expect(summary.warnings.join(' ')).toContain('locally persisted data');
    expect(summary.warnings.join(' ')).toContain('Growing niches');
  });
});
