import type { Market, ProductEntryStrategy } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import type {
  EntryContentDraft,
  EntryContentInput,
  EntryServicePort,
  McpServices,
} from '../services.ts';
import { ToolRegistry } from '../tool-registry.ts';
import { createFakeServices, testEntryContentDraft } from '../testing.ts';
import { entryStrategyTools } from './entry-strategy.ts';

const market: Market = { id: 'US', countryCode: 'US', name: 'United States', currency: 'USD' };

const available: ProductEntryStrategy = {
  productId: 'p1',
  marketId: 'US',
  status: 'available',
  missing: ['marketing_plan'],
  warnings: [],
  evidenceIds: ['ev-1', 'ev-q'],
  strategy: {
    opportunityId: 'op-1',
    targetMarkets: ['US'],
    productConcepts: [
      {
        name: 'Linen tote',
        description: 'Washable',
        differentiation: 'Laptop sleeve variant',
        evidenceIds: ['ev-1'],
      },
    ],
    differentiationStrategies: ['Laptop sleeve variant'],
    sourcingRecommendations: [],
    pricingStrategy: { currency: 'USD', targetPrice: 25, evidenceIds: ['ev-1'] },
    listingStrategy: {
      keywords: [],
      descriptionPoints: [],
      imageGuidance: [],
      evidenceIds: [],
    },
    marketingStrategy: { channels: [], messaging: [], launchPlan: [], evidenceIds: [] },
    risks: [],
    actionPlan: [],
    evidenceIds: ['ev-1'],
  },
};

const conditional: ProductEntryStrategy = {
  productId: 'p1',
  marketId: 'US',
  status: 'conditional',
  missing: ['price_distribution'],
  warnings: ['competitors missing'],
  evidenceIds: [],
};

function setup(entry: ProductEntryStrategy, overrides: Partial<McpServices> = {}) {
  const getEntryStrategy = vi.fn(async () => entry);
  const recorded: Array<{ kind: string; scope: Record<string, unknown> }> = [];
  const services = {
    entry: { getEntryStrategy } satisfies EntryServicePort,
    products: {
      findProductIdByOpportunity: (id: string) => (id === 'op-1' ? 'p1' : undefined),
      resolveMarket: () => market,
    },
    opportunities: { findById: () => ({ targetMarkets: ['US'] }) },
    runs: {
      recordArtifact: async (input: { kind: string; scope: Record<string, unknown> }) => {
        recorded.push(input);
        return input;
      },
    },
    ...overrides,
  } as unknown as McpServices;
  const registry = new ToolRegistry();
  for (const tool of entryStrategyTools(services)) registry.register(tool);
  return { registry, getEntryStrategy, recorded };
}

type Result = {
  status: string;
  warnings: string[];
  evidenceIds: string[];
  concepts?: unknown[];
  strategies?: string[];
  count?: number;
  entry?: ProductEntryStrategy;
  draft?: EntryContentDraft;
};

describe('entry strategy MCP tools', () => {
  it('returns concepts and records an entry artifact', async () => {
    const { registry, getEntryStrategy, recorded } = setup(available);
    const result = (await registry.call(
      'generate_product_concepts',
      { opportunityId: 'op-1', researchId: 'run-1' },
      {},
    )) as Result;

    expect(result.status).toBe('ok');
    expect(result.count).toBe(1);
    expect(result.evidenceIds).toEqual(['ev-1', 'ev-q']);
    expect(getEntryStrategy).toHaveBeenCalledWith({ productId: 'p1', market });
    expect(recorded[0]?.kind).toBe('entry');
  });

  it('returns differentiation strategies', async () => {
    const { registry } = setup(available);
    const result = (await registry.call(
      'recommend_differentiation',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;
    expect(result.status).toBe('ok');
    expect(result.strategies).toEqual(['Laptop sleeve variant']);
  });

  it('returns the full plan', async () => {
    const { registry } = setup(available);
    const result = (await registry.call(
      'generate_market_entry_plan',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;
    expect(result.status).toBe('ok');
    expect(result.entry?.strategy?.pricingStrategy.targetPrice).toBe(25);
    expect(result.warnings).toContain('missing: marketing_plan');
  });

  it('reports insufficient_data for a conditional strategy without inventing output', async () => {
    const { registry, recorded } = setup(conditional);
    const concepts = (await registry.call(
      'generate_product_concepts',
      { productId: 'p1', market: 'US', researchId: 'run-1' },
      {},
    )) as Result;
    const plan = (await registry.call(
      'generate_market_entry_plan',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;

    expect(concepts.status).toBe('insufficient_data');
    expect(concepts.concepts).toEqual([]);
    expect(concepts.warnings).toEqual(['missing: price_distribution', 'competitors missing']);
    expect(plan.status).toBe('insufficient_data');
    expect(plan.entry?.strategy).toBeUndefined();
    expect(recorded).toHaveLength(0);
  });

  it('reports not_found when the opportunity has no promoted product', async () => {
    const { registry, getEntryStrategy } = setup(available);
    const result = (await registry.call(
      'recommend_differentiation',
      { opportunityId: 'op-unknown', market: 'US' },
      {},
    )) as Result;
    expect(result.status).toBe('not_found');
    expect(getEntryStrategy).not.toHaveBeenCalled();
  });

  it('requires an opportunity or product id', async () => {
    const { registry } = setup(available);
    await expect(registry.call('generate_market_entry_plan', {}, {})).rejects.toThrow();
  });

  it('answers unsupported when the entry service is not wired', async () => {
    const { registry } = setup(available, { entry: undefined });
    const result = (await registry.call(
      'generate_market_entry_plan',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;
    expect(result.status).toBe('unsupported');
  });

  it('attaches a model-backed draft and scopes evidence to the entry', async () => {
    const generate = vi.fn(async (_input: EntryContentInput) => testEntryContentDraft);
    const services = createFakeServices({
      entry: { getEntryStrategy: async () => available },
      entryContent: { generate },
    });
    const registry = new ToolRegistry();
    for (const tool of entryStrategyTools(services)) registry.register(tool);

    const result = (await registry.call(
      'generate_market_entry_plan',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;

    expect(result.status).toBe('ok');
    expect(result.draft?.productConcepts[0]?.name).toBe(
      testEntryContentDraft.productConcepts[0]?.name,
    );
    expect(generate).toHaveBeenCalledTimes(1);
    const input = generate.mock.calls[0]?.[0];
    expect(input?.allowedEvidenceIds).toEqual(available.evidenceIds);
    expect(input).toMatchObject({
      productName: 'Botanical Wall Art',
      market: 'US',
      competitionGaps: ['Laptop sleeve variant'],
      customerPainPoints: [],
      customerMotivations: [],
      pricing: { currency: 'USD', targetPrice: 25 },
    });

    const concepts = (await registry.call(
      'generate_product_concepts',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;
    const differentiation = (await registry.call(
      'recommend_differentiation',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;
    expect(concepts.draft?.productConcepts[0]?.name).toBe(
      testEntryContentDraft.productConcepts[0]?.name,
    );
    expect(differentiation.draft?.productConcepts[0]?.name).toBe(
      testEntryContentDraft.productConcepts[0]?.name,
    );
  });

  it('keeps the deterministic output with a warning when draft generation fails', async () => {
    const generate = vi.fn(async (): Promise<EntryContentDraft> => {
      throw new Error('model offline');
    });
    const services = createFakeServices({
      entry: { getEntryStrategy: async () => available },
      entryContent: { generate },
    });
    const registry = new ToolRegistry();
    for (const tool of entryStrategyTools(services)) registry.register(tool);

    const result = (await registry.call(
      'generate_market_entry_plan',
      { productId: 'p1', market: 'US' },
      {},
    )) as Result;

    expect(result.status).toBe('ok');
    expect(result.warnings).toContain('model-backed draft was not generated: model offline');
    expect(result.entry?.strategy?.pricingStrategy.targetPrice).toBe(25);
    expect(result.draft).toBeUndefined();
  });
});
