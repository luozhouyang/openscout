import type { ProductDetail } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createProductsIpcHandlers,
  PRODUCT_IPC_CHANNELS,
  type ProductsServicePort,
} from './products';

const DETAIL: ProductDetail = {
  product: {
    id: 'p1',
    canonicalName: 'Wall art',
    attributes: {},
    productType: 'unknown',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    status: 'provisional',
    decision: 'undecided',
  },
  listings: [],
  keywords: [],
  competitors: [],
  opportunities: [],
  pendingMatches: [],
  summary: {
    id: 'p1',
    canonicalName: 'Wall art',
    status: 'provisional',
    decision: 'undecided',
    platforms: [],
    listingCount: 0,
    priceRanges: [],
    reviewCoverage: 0,
  },
  evidenceIds: [],
  warnings: [],
};

/** Every port method defaults to an inert spy; tests override only what they assert. */
function createService(overrides: Partial<ProductsServicePort> = {}): ProductsServicePort {
  return {
    list: vi.fn(),
    listKeywordFacets: vi.fn(() => []),
    get: vi.fn(),
    update: vi.fn(),
    merge: vi.fn(),
    split: vi.fn(),
    archive: vi.fn(),
    delete: vi.fn(() => false),
    listMatches: vi.fn(),
    resolveMatch: vi.fn(),
    promoteOpportunity: vi.fn(),
    updateKeywords: vi.fn(),
    updateCompetitors: vi.fn(),
    updateOpportunities: vi.fn(),
    suggestKeywords: vi.fn(),
    suggestCompetitors: vi.fn(),
    getEvidence: vi.fn(),
    ...overrides,
  };
}

describe('products IPC handlers', () => {
  it('registers exactly the product channels', () => {
    const handlers = createProductsIpcHandlers({ products: createService() });

    expect(Object.keys(handlers).sort()).toEqual([...PRODUCT_IPC_CHANNELS].sort());
    expect(Object.keys(handlers)).toHaveLength(PRODUCT_IPC_CHANNELS.length);
  });

  it('delegates keyword backfill and forwards dryRun', async () => {
    const backfillKeywords = vi.fn(() => ({
      tasksScanned: 1,
      tasksWithChunks: 1,
      listingsScanned: 2,
      keywordsCreated: 1,
      linksCreated: 2,
      linksConfirmed: 1,
      linksProposed: 1,
      warnings: [],
    }));
    const handlers = createProductsIpcHandlers({
      products: createService(),
      backfillKeywords,
    });

    await expect(handlers['products.backfillKeywords']({ dryRun: true })).resolves.toEqual({
      tasksScanned: 1,
      tasksWithChunks: 1,
      listingsScanned: 2,
      keywordsCreated: 1,
      linksCreated: 2,
      linksConfirmed: 1,
      linksProposed: 1,
      warnings: [],
    });
    expect(backfillKeywords).toHaveBeenCalledWith({ dryRun: true });
  });

  it('returns NOT_IMPLEMENTED when keyword backfill is not wired', async () => {
    const handlers = createProductsIpcHandlers({ products: createService() });

    await expect(handlers['products.backfillKeywords']({ dryRun: true })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });

  it('delegates keyword facets for the list filter', async () => {
    const listKeywordFacets = vi.fn(() => [
      { keywordId: 'k1', term: 'linen tote', productCount: 2 },
    ]);
    const handlers = createProductsIpcHandlers({ products: createService({ listKeywordFacets }) });

    await expect(handlers['products.listKeywordFacets'](undefined)).resolves.toEqual([
      { keywordId: 'k1', term: 'linen tote', productCount: 2 },
    ]);
  });

  it('delegates review pagination to the analysis service', async () => {
    const listReviews = vi.fn(async () => ({ items: [], total: 0 }));
    const handlers = createProductsIpcHandlers({
      products: createService(),
      analysis: {
        getDemandAnalysis: vi.fn(),
        getCompetitionAnalysis: vi.fn(),
        getCustomerAnalysis: vi.fn(),
        getEntryStrategy: vi.fn(),
        getReviewSummary: vi.fn(),
        listReviews,
      },
    });

    await handlers['products.getReviews']({ productId: 'p1', limit: 20, offset: 0 });
    expect(listReviews).toHaveBeenCalledWith('p1', { limit: 20, offset: 0 });
  });

  it('delegates list filters without inventing defaults', async () => {
    const list = vi.fn(() => ({ items: [], total: 0 }));
    const handlers = createProductsIpcHandlers({ products: createService({ list }) });

    await handlers['products.list']({ status: 'provisional', limit: 20 });
    expect(list).toHaveBeenCalledWith({ status: 'provisional', limit: 20 });
  });

  it('delegates listMatches pagination unchanged', async () => {
    const listMatches = vi.fn(() => ({ groups: [], total: 0 }));
    const handlers = createProductsIpcHandlers({ products: createService({ listMatches }) });

    await handlers['products.listMatches']({});
    expect(listMatches).toHaveBeenCalledWith({});
  });

  it('requires a target product when merging a match', async () => {
    const resolveMatch = vi.fn(() => ({ merged: true }));
    const handlers = createProductsIpcHandlers({ products: createService({ resolveMatch }) });

    await handlers['products.resolveMatch']({
      matchId: 'm1',
      action: 'merge',
      targetProductId: 'p1',
    });
    expect(resolveMatch).toHaveBeenCalledWith({
      matchId: 'm1',
      action: 'merge',
      targetProductId: 'p1',
    });
  });

  it('returns the product detail from get', async () => {
    const get = vi.fn(() => DETAIL);
    const handlers = createProductsIpcHandlers({ products: createService({ get }) });

    await expect(handlers['products.get']({ id: 'p1' })).resolves.toEqual(DETAIL);
    expect(get).toHaveBeenCalledWith('p1');
  });

  it('fails with PRODUCT_NOT_FOUND when get misses', async () => {
    const handlers = createProductsIpcHandlers({
      products: createService({ get: () => undefined }),
    });

    await expect(handlers['products.get']({ id: 'missing' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringContaining('PRODUCT_NOT_FOUND'),
      context: { reason: 'not_found', productId: 'missing' },
    });
  });

  it('splits the id off the update patch', async () => {
    const update = vi.fn(() => DETAIL.product);
    const handlers = createProductsIpcHandlers({ products: createService({ update }) });

    await handlers['products.update']({ id: 'p1', canonicalName: 'Renamed', decision: 'watch' });
    expect(update).toHaveBeenCalledWith('p1', { canonicalName: 'Renamed', decision: 'watch' });
  });

  it('delegates merge, split and archive with positional ids', async () => {
    const merge = vi.fn(() => DETAIL.product);
    const split = vi.fn(() => DETAIL.product);
    const archive = vi.fn(() => DETAIL.product);
    const handlers = createProductsIpcHandlers({
      products: createService({ merge, split, archive }),
    });

    await handlers['products.merge']({ targetId: 'p1', sourceIds: ['p2', 'p3'] });
    await handlers['products.split']({ productId: 'p1', listingId: 'l1' });
    await handlers['products.archive']({ id: 'p1' });

    expect(merge).toHaveBeenCalledWith('p1', ['p2', 'p3']);
    expect(split).toHaveBeenCalledWith('p1', 'l1');
    expect(archive).toHaveBeenCalledWith('p1');
  });

  it('deletes a product and recomputes its linked opportunities', async () => {
    const get = vi.fn(() => ({
      ...DETAIL,
      opportunities: [
        {
          productId: 'p1',
          opportunityId: 'op1',
          name: 'Linen niche',
          status: 'candidate',
          origin: 'manual' as const,
        },
      ],
    }));
    const remove = vi.fn(() => true);
    const recompute = vi.fn();
    const handlers = createProductsIpcHandlers({
      products: createService({ get, delete: remove }),
      scoring: { recompute },
    });

    await expect(handlers['products.delete']({ id: 'p1' })).resolves.toEqual({ deleted: true });
    expect(remove).toHaveBeenCalledWith('p1');
    expect(recompute).toHaveBeenCalledWith('op1');
  });

  it('keeps a successful delete when opportunity recomputation fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const get = vi.fn(() => ({
      ...DETAIL,
      opportunities: [
        {
          productId: 'p1',
          opportunityId: 'op1',
          name: 'Linen niche',
          status: 'candidate',
          origin: 'manual' as const,
        },
      ],
    }));
    const remove = vi.fn(() => true);
    const handlers = createProductsIpcHandlers({
      products: createService({ get, delete: remove }),
      scoring: {
        recompute: () => {
          throw new Error('scoring unavailable');
        },
      },
    });

    await expect(handlers['products.delete']({ id: 'p1' })).resolves.toEqual({ deleted: true });
    warn.mockRestore();
  });

  it('delegates opportunity promotion by opportunity id', async () => {
    const promoteOpportunity = vi.fn(() => DETAIL.product);
    const handlers = createProductsIpcHandlers({
      products: createService({ promoteOpportunity }),
    });

    await handlers['products.promoteOpportunity']({ opportunityId: 'o1' });
    expect(promoteOpportunity).toHaveBeenCalledWith('o1');
  });

  it('delegates the link updates unchanged', async () => {
    const updateKeywords = vi.fn(() => []);
    const updateCompetitors = vi.fn(() => []);
    const updateOpportunities = vi.fn(() => []);
    const handlers = createProductsIpcHandlers({
      products: createService({ updateKeywords, updateCompetitors, updateOpportunities }),
    });

    const keywords = { productId: 'p1', add: [{ term: 'wall art' }], confirm: ['k1'] };
    const competitors = { productId: 'p1', add: ['l1'], remove: ['l2'] };
    const opportunities = { productId: 'p1', add: ['o1'] };

    await handlers['products.updateKeywords'](keywords);
    await handlers['products.updateCompetitors'](competitors);
    await handlers['products.updateOpportunities'](opportunities);

    expect(updateKeywords).toHaveBeenCalledWith(keywords);
    expect(updateCompetitors).toHaveBeenCalledWith(competitors);
    expect(updateOpportunities).toHaveBeenCalledWith(opportunities);
  });

  it('delegates suggestion requests with their identifying ids', async () => {
    const suggestKeywords = vi.fn(() => []);
    const suggestCompetitors = vi.fn(() => []);
    const handlers = createProductsIpcHandlers({
      products: createService({ suggestKeywords, suggestCompetitors }),
    });

    await handlers['products.suggestKeywords']({ productId: 'p1' });
    await handlers['products.suggestCompetitors']({ productId: 'p1', marketId: 'US' });

    expect(suggestKeywords).toHaveBeenCalledWith('p1');
    expect(suggestCompetitors).toHaveBeenCalledWith('p1', 'US');
  });

  it('forwards an evidence limit only when one was supplied', async () => {
    const getEvidence = vi.fn(() => []);
    const handlers = createProductsIpcHandlers({ products: createService({ getEvidence }) });

    await handlers['products.getEvidence']({ productId: 'p1', limit: 10 });
    await handlers['products.getEvidence']({ productId: 'p2' });

    expect(getEvidence).toHaveBeenNthCalledWith(1, 'p1', 10);
    expect(getEvidence).toHaveBeenNthCalledWith(2, 'p2');
  });

  it('resolves the market before delegating demand analysis', async () => {
    const period = { start: '2026-09-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' };
    const getDemandAnalysis = vi.fn(async () => ({
      status: 'insufficient_data' as const,
      marketId: 'GB',
      period,
      trendPoints: [],
      warnings: [],
      evidenceIds: [],
    }));
    const handlers = createProductsIpcHandlers({
      products: createService(),
      analysis: {
        getDemandAnalysis,
        getCompetitionAnalysis: vi.fn(),
        getCustomerAnalysis: vi.fn(),
        getEntryStrategy: vi.fn(),
        getReviewSummary: vi.fn(),
        listReviews: vi.fn(),
      },
    });

    await handlers['products.getDemandAnalysis']({
      productId: 'p1',
      marketId: 'gb',
      period,
    });

    expect(getDemandAnalysis).toHaveBeenCalledWith({
      productId: 'p1',
      market: expect.objectContaining({ id: 'GB', countryCode: 'GB', currency: 'GBP' }),
      period,
    });
  });

  it('rejects an unsupported market before reaching the analysis service', async () => {
    const getDemandAnalysis = vi.fn();
    const handlers = createProductsIpcHandlers({
      products: createService(),
      analysis: {
        getDemandAnalysis,
        getCompetitionAnalysis: vi.fn(),
        getCustomerAnalysis: vi.fn(),
        getEntryStrategy: vi.fn(),
        getReviewSummary: vi.fn(),
        listReviews: vi.fn(),
      },
    });

    await expect(
      handlers['products.getDemandAnalysis']({
        productId: 'p1',
        marketId: 'JP',
        period: { start: '2026-09-01T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', context: { reason: 'unsupported_market' } });
    expect(getDemandAnalysis).not.toHaveBeenCalled();
  });

  it('resolves the market for competition and customer analysis', async () => {
    const getCompetitionAnalysis = vi.fn(async () => ({
      status: 'insufficient_data' as const,
      marketId: 'DE',
      competitorSource: 'none' as const,
      competitorCount: 0,
      topProducts: [],
      topSellers: [],
      differentiationOpportunities: [],
      confidence: 0,
      warnings: [],
      evidenceIds: [],
    }));
    const getCustomerAnalysis = vi.fn(async () => ({
      status: 'insufficient_data' as const,
      marketId: 'UK',
      segments: [],
      painPoints: [],
      motivations: [],
      countryDistribution: [],
      socialThemes: [],
      confidence: 0,
      warnings: [],
      evidenceIds: [],
    }));
    const handlers = createProductsIpcHandlers({
      products: createService(),
      analysis: {
        getDemandAnalysis: vi.fn(),
        getCompetitionAnalysis,
        getCustomerAnalysis,
        getEntryStrategy: vi.fn(),
        getReviewSummary: vi.fn(),
        listReviews: vi.fn(),
      },
    });

    await handlers['products.getCompetitionAnalysis']({ productId: 'p1', marketId: 'de' });
    await handlers['products.getCustomerAnalysis']({ productId: 'p1', marketId: 'UK' });

    expect(getCompetitionAnalysis).toHaveBeenCalledWith({
      productId: 'p1',
      market: expect.objectContaining({ id: 'DE', currency: 'EUR' }),
    });
    expect(getCustomerAnalysis).toHaveBeenCalledWith({
      productId: 'p1',
      market: expect.objectContaining({ id: 'UK', countryCode: 'GB' }),
    });
  });

  it('delegates review summary requests to the analysis service', async () => {
    const getReviewSummary = vi.fn(async () => ({
      status: 'ok' as const,
      collectedReviewCount: 1,
      ratingDistribution: [{ rating: 5, count: 1 }],
      themes: [],
      warnings: [],
      evidenceIds: [],
    }));
    const handlers = createProductsIpcHandlers({
      products: createService(),
      analysis: {
        getDemandAnalysis: vi.fn(),
        getCompetitionAnalysis: vi.fn(),
        getCustomerAnalysis: vi.fn(),
        getEntryStrategy: vi.fn(),
        getReviewSummary,
        listReviews: vi.fn(),
      },
    });

    await handlers['products.getReviewSummary']({ productId: 'p1' });
    expect(getReviewSummary).toHaveBeenCalledWith('p1');
  });

  it('resolves the market before delegating the entry strategy', async () => {
    const getEntryStrategy = vi.fn(async () => ({
      productId: 'p1',
      marketId: 'US',
      status: 'conditional' as const,
      missing: ['price_distribution'],
      warnings: [],
      evidenceIds: [],
    }));
    const handlers = createProductsIpcHandlers({
      products: createService(),
      analysis: {
        getDemandAnalysis: vi.fn(),
        getCompetitionAnalysis: vi.fn(),
        getCustomerAnalysis: vi.fn(),
        getEntryStrategy,
        getReviewSummary: vi.fn(),
        listReviews: vi.fn(),
      },
    });

    await handlers['products.getEntryStrategy']({ productId: 'p1', marketId: 'US' });
    expect(getEntryStrategy).toHaveBeenCalledWith({
      productId: 'p1',
      market: expect.objectContaining({ id: 'US', currency: 'USD' }),
    });
  });

  it('fails analysis channels closed when no analysis service is wired', async () => {
    const handlers = createProductsIpcHandlers({ products: createService() });

    await expect(
      handlers['products.getCustomerAnalysis']({ productId: 'p1', marketId: 'US' }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });
});
