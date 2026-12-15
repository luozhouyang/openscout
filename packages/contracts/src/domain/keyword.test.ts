import { describe, expect, it } from 'vitest';

import {
  KeywordLinkStatusSchema,
  KeywordMetricImportRequestSchema,
  KeywordSerpResultSchema,
  KeywordSourceKindSchema,
} from './keyword.ts';
import { ProductUpdateKeywordsInputSchema } from './product-workspace.ts';

describe('keyword contracts', () => {
  it('parses an import request and rejects a non-kebab source id', () => {
    const request = KeywordMetricImportRequestSchema.safeParse({
      format: 'csv',
      content: 'keyword,metric,value\nlinen tote,search_volume,120',
      source: { id: 'manual-export', method: 'manual csv', url: 'https://example.com/export' },
    });
    expect(request.success).toBe(true);

    expect(
      KeywordMetricImportRequestSchema.safeParse({
        format: 'csv',
        content: 'keyword,metric,value',
        source: { id: 'Manual Export', method: 'manual csv' },
      }).success,
    ).toBe(false);
  });

  it('requires a positive serp position and a bounded rating', () => {
    const base = {
      id: 'result-1',
      snapshotId: 'snapshot-1',
      position: 3,
      resultType: 'organic',
      platform: 'etsy',
      listingExternalId: '123',
      title: 'Linen tote',
      url: 'https://www.etsy.com/listing/123',
      price: 20,
      currency: 'USD',
      rating: 4.8,
      reviewCount: 12,
    };

    expect(KeywordSerpResultSchema.safeParse(base).success).toBe(true);
    expect(KeywordSerpResultSchema.safeParse({ ...base, position: 0 }).success).toBe(false);
    expect(KeywordSerpResultSchema.safeParse({ ...base, rating: 5.1 }).success).toBe(false);
    expect(KeywordSerpResultSchema.parse({ ...base, currency: 'usd' }).currency).toBe('USD');
  });

  it('accepts ignored link status and every source kind', () => {
    expect(KeywordLinkStatusSchema.parse('ignored')).toBe('ignored');
    expect(KeywordSourceKindSchema.options).toContain('serp_observed');
    expect(KeywordSourceKindSchema.options).toContain('search_query');
  });

  it('accepts ignored keyword ids in the product keyword update input', () => {
    const parsed = ProductUpdateKeywordsInputSchema.parse({
      productId: 'product-1',
      ignore: ['keyword-1'],
    });
    expect(parsed.ignore).toEqual(['keyword-1']);
  });
});
