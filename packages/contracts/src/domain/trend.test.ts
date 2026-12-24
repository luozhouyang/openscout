import { describe, expect, it } from 'vitest';

import {
  TrendImportDocumentSchema,
  TrendImportRequestSchema,
  TrendListingViewInputSchema,
  TrendListingViewResultSchema,
  TrendMarketViewInputSchema,
  TrendMarketViewSchema,
  TrendSourceDescriptorSchema,
} from './trend.ts';

describe('trend contracts', () => {
  it('accepts a valid JSON import request and rejects an empty point', () => {
    const request = TrendImportRequestSchema.safeParse({
      format: 'json',
      content: JSON.stringify({
        version: 1,
        series: [
          {
            kind: 'keyword',
            keyword: 'ceramic mug',
            marketId: 'US',
            points: [{ observedAt: '2026-01-01T00:00:00.000Z', searchVolume: 120 }],
          },
        ],
      }),
      source: { id: 'manual', type: 'user_provided', methodology: 'manual export' },
    });
    expect(request.success).toBe(true);
    expect(
      TrendImportDocumentSchema.safeParse({
        version: 1,
        series: [
          { kind: 'keyword', keyword: 'mug', points: [{ observedAt: '2026-01-01T00:00:00.000Z' }] },
        ],
      }).success,
    ).toBe(false);
    expect(
      TrendImportRequestSchema.safeParse({
        format: 'json',
        content: '{}',
        source: { id: 'Bad Slug', type: 'user_provided' },
      }).success,
    ).toBe(false);
  });

  it('validates source descriptors, market view input and consensus output', () => {
    expect(
      TrendSourceDescriptorSchema.parse({
        id: 'manual',
        label: 'Manual import',
        kind: 'import',
        subjectKinds: ['keyword'],
        capabilities: { search: false, history: true, refresh: false },
        authRequired: false,
        units: ['searchVolume', 'trendIndex'],
        status: 'available',
      }),
    ).toMatchObject({ kind: 'import' });
    expect(TrendMarketViewInputSchema.parse({ marketId: 'US', limit: 100 })).toMatchObject({
      marketId: 'US',
    });
    const view = TrendMarketViewSchema.parse({
      status: 'insufficient_data',
      marketId: 'US',
      series: [],
      sources: [],
      consensus: [],
      coverage: { keywordCount: 0, seriesCount: 0, pointCount: 0 },
      warnings: ['no keyword trend data'],
    });
    expect(view.series).toEqual([]);
  });

  it('validates listing trend view and input requiring exactly one subject', () => {
    expect(TrendListingViewInputSchema.safeParse({ listingId: 'l1' }).success).toBe(true);
    expect(TrendListingViewInputSchema.safeParse({ productId: 'p1' }).success).toBe(true);
    expect(
      TrendListingViewInputSchema.safeParse({ listingId: 'l1', productId: 'p1' }).success,
    ).toBe(false);
    const result = TrendListingViewResultSchema.parse({
      status: 'insufficient_data',
      listings: [
        {
          status: 'insufficient_data',
          listing: { id: 'l1', platformId: 'etsy', externalId: '123' },
          series: [],
          coverage: { observationCount: 0 },
          warnings: ['needs_at_least_two_observations'],
        },
      ],
      warnings: ['local_observations'],
    });
    expect(result.status).toBe('insufficient_data');
  });
});
