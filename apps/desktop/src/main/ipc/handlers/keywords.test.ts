import type { KeywordDetail } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createKeywordsIpcHandlers,
  KEYWORDS_IPC_CHANNELS,
  type KeywordsServicePort,
} from './keywords';

const DETAIL: KeywordDetail = {
  keyword: { id: 'k1', term: 'linen tote', normalizedTerm: 'linen tote', marketId: 'US' },
  snapshots: [],
  products: [],
  observations: [],
  trendPoints: [],
  estimates: [],
};

const PRODUCT_KEYWORDS = {
  productId: 'p1',
  keywords: [],
  observed: [],
};

function createService(overrides: Partial<KeywordsServicePort> = {}): KeywordsServicePort {
  return {
    list: vi.fn(() => ({ items: [], total: 0 })),
    get: vi.fn(),
    getProductKeywords: vi.fn(() => PRODUCT_KEYWORDS),
    extractProductKeywords: vi.fn(() => PRODUCT_KEYWORDS),
    importMetrics: vi.fn(() => ({
      inserted: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      warnings: [],
    })),
    ...overrides,
  };
}

describe('keywords IPC handlers', () => {
  it('registers exactly the keyword channels', () => {
    const handlers = createKeywordsIpcHandlers({ keywords: createService() });

    expect(Object.keys(handlers).sort()).toEqual([...KEYWORDS_IPC_CHANNELS].sort());
    expect(Object.keys(handlers)).toHaveLength(KEYWORDS_IPC_CHANNELS.length);
  });

  it('delegates list filters unchanged', async () => {
    const list = vi.fn(() => ({ items: [], total: 0 }));
    const handlers = createKeywordsIpcHandlers({ keywords: createService({ list }) });

    const input = { query: 'linen', marketId: 'US', platformId: 'etsy', limit: 20, offset: 0 };
    await expect(handlers['keywords.list'](input)).resolves.toEqual({ items: [], total: 0 });
    expect(list).toHaveBeenCalledWith(input);
  });

  it('returns keyword detail and maps a miss to KEYWORD_NOT_FOUND', async () => {
    const get = vi.fn(() => DETAIL);
    const handlers = createKeywordsIpcHandlers({ keywords: createService({ get }) });

    await expect(handlers['keywords.get']({ id: 'k1' })).resolves.toEqual(DETAIL);
    expect(get).toHaveBeenCalledWith('k1');

    const missing = createKeywordsIpcHandlers({
      keywords: createService({ get: () => undefined }),
    });
    await expect(missing['keywords.get']({ id: 'missing' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('KEYWORD_NOT_FOUND'),
      context: { reason: 'not_found', keywordId: 'missing' },
    });
  });

  it('delegates product keyword reads, extraction and metric import', async () => {
    const getProductKeywords = vi.fn(() => PRODUCT_KEYWORDS);
    const extractProductKeywords = vi.fn(() => PRODUCT_KEYWORDS);
    const importMetrics = vi.fn(() => ({
      inserted: 2,
      updated: 1,
      unchanged: 0,
      skipped: 1,
      warnings: ['one row skipped'],
    }));
    const handlers = createKeywordsIpcHandlers({
      keywords: createService({ getProductKeywords, extractProductKeywords, importMetrics }),
    });

    await expect(handlers['keywords.getProductKeywords']({ productId: 'p1' })).resolves.toEqual(
      PRODUCT_KEYWORDS,
    );
    await expect(handlers['keywords.extractProductKeywords']({ productId: 'p1' })).resolves.toEqual(
      PRODUCT_KEYWORDS,
    );
    const request = {
      format: 'csv' as const,
      content: 'keyword,metric,value',
      source: { id: 'manual-export', method: 'manual csv' },
    };
    await expect(handlers['keywords.importMetrics'](request)).resolves.toMatchObject({
      inserted: 2,
      updated: 1,
      skipped: 1,
    });

    expect(getProductKeywords).toHaveBeenCalledWith('p1');
    expect(extractProductKeywords).toHaveBeenCalledWith('p1');
    expect(importMetrics).toHaveBeenCalledWith(request);
  });
});
