import type {
  Market,
  ProductCompetitionAnalysis,
  ProductCustomerAnalysis,
  ProductDemandAnalysis,
  ProductDetail,
  ProductRecord,
  ProductSummary,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it, vi } from 'vitest';

import type { ProductMcpPort } from '../services.ts';
import { ToolRegistry } from '../tool-registry.ts';
import { productTools } from './products.ts';

const NOW = '2026-12-14T00:00:00.000Z';

const market: Market = {
  id: 'US',
  countryCode: 'US',
  name: 'United States',
  currency: 'USD',
};

const product: ProductRecord = {
  id: 'product-1',
  canonicalName: 'Botanical Wall Art',
  attributes: {},
  productType: 'digital',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  status: 'provisional',
  decision: 'undecided',
};

const summary: ProductSummary = {
  id: product.id,
  canonicalName: product.canonicalName,
  status: product.status,
  decision: product.decision,
  platforms: ['etsy'],
  listingCount: 1,
  priceRanges: [{ currency: 'USD', min: 10, max: 20, count: 1 }],
  reviewCoverage: 0,
};

const detail: ProductDetail = {
  product,
  listings: [],
  keywords: [],
  competitors: [],
  opportunities: [],
  pendingMatches: [],
  summary,
  evidenceIds: ['ev-1'],
  warnings: [],
};

const demand: ProductDemandAnalysis = {
  status: 'ok',
  marketId: 'US',
  period: { start: '2026-09-15T00:00:00.000Z', end: NOW },
  trendPoints: [],
  warnings: [],
  evidenceIds: ['ev-1'],
};

const competition: ProductCompetitionAnalysis = {
  status: 'insufficient_data',
  marketId: 'US',
  competitorSource: 'none',
  competitorCount: 0,
  topProducts: [],
  topSellers: [],
  differentiationOpportunities: [],
  confidence: 0,
  warnings: ['product.competitorsMissing'],
  evidenceIds: [],
};

const customer: ProductCustomerAnalysis = {
  status: 'ok',
  marketId: 'US',
  segments: [{ name: 'Gift buyers' }],
  painPoints: [],
  motivations: [],
  countryDistribution: [],
  socialThemes: [],
  confidence: 0.6,
  warnings: [],
  evidenceIds: ['ev-1'],
};

function createPort(overrides: Partial<ProductMcpPort> = {}): ProductMcpPort {
  return {
    list: () => ({ items: [summary], total: 1 }),
    get: (id) => (id === product.id ? detail : undefined),
    merge: () => product,
    promoteOpportunity: () => product,
    resolveMarket: () => market,
    getDemandAnalysis: async () => demand,
    getCompetitionAnalysis: async () => competition,
    getCustomerAnalysis: async () => customer,
    findProductIdByOpportunity: () => undefined,
    ...overrides,
  };
}

function registryFor(port: ProductMcpPort): ToolRegistry {
  const registry = new ToolRegistry();
  for (const tool of productTools({
    products: port,
    now: () => new Date(NOW),
  } as never)) {
    registry.register(tool);
  }
  return registry;
}

describe('product MCP tools', () => {
  it('registers the five product tools', () => {
    const tools = productTools({
      products: {
        list: vi.fn(),
        get: vi.fn(),
        getDemandAnalysis: vi.fn(),
        merge: vi.fn(),
        promoteOpportunity: vi.fn(),
      },
    } as never);
    expect(tools.map((tool) => tool.name)).toEqual([
      'list_products',
      'get_product',
      'get_product_analysis',
      'merge_products',
      'promote_opportunity_to_product',
    ]);
  });

  it('marks merge and promotion as mutating', () => {
    const tools = productTools({ products: {} } as never);
    const mutating = tools.filter((tool) => tool.mutates).map((tool) => tool.name);
    expect(mutating).toEqual(['merge_products', 'promote_opportunity_to_product']);
  });

  it('lists persisted products without inventing evidence or zero metrics', async () => {
    const registry = registryFor(createPort());
    const result = (await registry.call('list_products', { query: 'wall art', limit: 10 }, {})) as {
      status: string;
      total: number;
      evidenceIds: string[];
      warnings: string[];
      items: Array<{ id: string; reviewCoverage: number; reviewCount?: number }>;
    };

    expect(result.status).toBe('ok');
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ id: product.id, reviewCoverage: 0 });
    expect(result.items[0]?.reviewCount).toBeUndefined();
    expect(result.evidenceIds).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('returns ok for a successful empty list', async () => {
    const registry = registryFor(createPort({ list: () => ({ items: [], total: 0 }) }));
    const result = (await registry.call('list_products', {}, {})) as {
      status: string;
      total: number;
      warnings: string[];
    };

    expect(result.status).toBe('ok');
    expect(result.total).toBe(0);
    expect(result.warnings).toEqual(['no persisted products matched the filters']);
  });

  it('returns a not_found result for an unknown product', async () => {
    const registry = registryFor(createPort());
    const result = (await registry.call('get_product', { id: 'missing' }, {})) as {
      status: string;
      warnings: string[];
    };

    expect(result.status).toBe('not_found');
    expect(result.warnings[0]).toContain('missing');
  });

  it('returns the product detail with its evidence ids', async () => {
    const registry = registryFor(createPort());
    const result = (await registry.call('get_product', { id: product.id }, {})) as {
      status: string;
      evidenceIds: string[];
      detail: ProductDetail;
    };

    expect(result.status).toBe('ok');
    expect(result.evidenceIds).toEqual(['ev-1']);
    expect(result.detail.product.id).toBe(product.id);
  });

  it('maps the demand section and defaults the period to 90 days', async () => {
    const getDemandAnalysis = vi.fn(async () => demand);
    const registry = registryFor(createPort({ getDemandAnalysis }));

    const result = (await registry.call(
      'get_product_analysis',
      { productId: product.id, marketId: 'US', section: 'demand' },
      {},
    )) as { status: string; section: string; analysis: ProductDemandAnalysis };

    expect(result.status).toBe('ok');
    expect(result.section).toBe('demand');
    expect(result.analysis.marketId).toBe('US');
    expect(getDemandAnalysis).toHaveBeenCalledWith({
      productId: product.id,
      market,
      period: { start: '2026-09-15T00:00:00.000Z', end: NOW },
    });
  });

  it('maps competition and customer to their own service calls', async () => {
    const getCompetitionAnalysis = vi.fn(async () => competition);
    const getCustomerAnalysis = vi.fn(async () => customer);
    const registry = registryFor(createPort({ getCompetitionAnalysis, getCustomerAnalysis }));

    const competitionResult = (await registry.call(
      'get_product_analysis',
      { productId: product.id, marketId: 'US', section: 'competition' },
      {},
    )) as { status: string; analysis: ProductCompetitionAnalysis };
    const customerResult = (await registry.call(
      'get_product_analysis',
      { productId: product.id, marketId: 'US', section: 'customer' },
      {},
    )) as { status: string; analysis: ProductCustomerAnalysis };

    expect(competitionResult.status).toBe('insufficient_data');
    expect(competitionResult.analysis.competitorCount).toBe(0);
    expect(getCompetitionAnalysis).toHaveBeenCalledWith({ productId: product.id, market });
    expect(customerResult.status).toBe('ok');
    expect(customerResult.analysis.segments[0]?.name).toBe('Gift buyers');
    expect(getCustomerAnalysis).toHaveBeenCalledWith({ productId: product.id, market });
  });

  it('turns analysis failures into insufficient_data instead of throwing', async () => {
    const getCustomerAnalysis = vi.fn(async () => {
      throw new AppError('INTERNAL_ERROR', 'customer analysis unavailable');
    });
    const registry = registryFor(createPort({ getCustomerAnalysis }));

    const result = (await registry.call(
      'get_product_analysis',
      { productId: product.id, marketId: 'US', section: 'customer' },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[]; analysis?: unknown };

    expect(result.status).toBe('insufficient_data');
    expect(result.warnings).toEqual(['customer analysis unavailable']);
    expect(result.evidenceIds).toEqual([]);
    expect(result.analysis).toBeUndefined();
  });

  it('reports an unknown market as unsupported', async () => {
    const registry = registryFor(
      createPort({
        resolveMarket: () => {
          throw new AppError('INVALID_INPUT', 'unsupported market: ZZ');
        },
      }),
    );

    const result = (await registry.call(
      'get_product_analysis',
      { productId: product.id, marketId: 'ZZ', section: 'demand' },
      {},
    )) as { status: string; warnings: string[] };

    expect(result.status).toBe('unsupported');
    expect(result.warnings).toEqual(['unsupported market: ZZ']);
  });

  it('answers unsupported when the product port is not wired', async () => {
    const registry = new ToolRegistry();
    for (const tool of productTools({} as never)) {
      registry.register(tool);
    }

    const result = (await registry.call('list_products', {}, {})) as {
      status: string;
      warnings: string[];
    };

    expect(result.status).toBe('unsupported');
    expect(result.warnings[0]).toContain('not available');
  });

  it('requires confirmation before merging and delegates to the service', async () => {
    const merge = vi.fn(() => product);
    const registry = registryFor(createPort({ merge }));

    await expect(
      registry.call('merge_products', { targetId: product.id, sourceIds: ['product-2'] }, {}),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const result = (await registry.call(
      'merge_products',
      { targetId: product.id, sourceIds: ['product-2'] },
      { confirmed: true },
    )) as { status: string; product?: ProductRecord };

    expect(result.status).toBe('ok');
    expect(result.product?.id).toBe(product.id);
    expect(merge).toHaveBeenCalledWith(product.id, ['product-2']);
  });

  it('requires confirmation before promotion and delegates to the service', async () => {
    const promoteOpportunity = vi.fn(() => product);
    const registry = registryFor(createPort({ promoteOpportunity }));

    const result = (await registry.call(
      'promote_opportunity_to_product',
      { opportunityId: 'op-1' },
      { confirmed: true },
    )) as { status: string; product?: ProductRecord };

    expect(result.status).toBe('ok');
    expect(result.product?.id).toBe(product.id);
    expect(promoteOpportunity).toHaveBeenCalledWith('op-1');
  });
});
