import { describe, expect, it } from 'vitest';

import { createTrendsIpcHandlers } from './trends.ts';

describe('trends IPC handlers', () => {
  it('delegates import/marketView/sources with validated input', async () => {
    const calls: string[] = [];
    const handlers = createTrendsIpcHandlers({
      trends: {
        importDocument: (input) => {
          calls.push(input.format);
          return {
            status: 'ok',
            sourceId: input.source.id,
            seriesProcessed: 1,
            keywordsCreated: 1,
            keywordObservations: { inserted: 1, updated: 0, unchanged: 0, skipped: 0 },
            trendObservations: { inserted: 0, updated: 0, unchanged: 0, skipped: 0 },
            errors: [],
            warnings: [],
          };
        },
        getMarketView: (input) => {
          calls.push(input.marketId);
          return {
            status: 'insufficient_data',
            marketId: input.marketId,
            series: [],
            sources: [],
            consensus: [],
            coverage: { keywordCount: 0, seriesCount: 0, pointCount: 0 },
            warnings: [],
          };
        },
        getListingView: (input) => {
          calls.push(input.listingId ?? input.productId ?? '');
          return {
            status: 'insufficient_data',
            listings: [],
            warnings: ['local_observations'],
          };
        },
        listSources: () => [],
      },
    });
    const result = await handlers['trends.import']({
      format: 'json',
      content: '{"version":1,"series":[]}',
      source: { id: 'manual', type: 'user_provided' },
    });
    expect(result.status).toBe('ok');
    expect(calls).toEqual(['json']);
    expect((await handlers['trends.getMarketView']({ marketId: 'US' })).marketId).toBe('US');
    const listingView = await handlers['trends.getListingView']({ listingId: 'listing-1' });
    expect(listingView).toEqual({
      status: 'insufficient_data',
      listings: [],
      warnings: ['local_observations'],
    });
    expect(calls).toEqual(['json', 'US', 'listing-1']);
    expect(await handlers['trends.listSources'](undefined)).toEqual([]);
  });
});
