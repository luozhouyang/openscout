import { describe, expect, it } from 'vitest';

import { createToolRegistry } from './tools/index.ts';
import {
  EXPECTED_TOOL_NAMES,
  createFakeServices,
  testCreatedTask,
  testListing,
  testTask,
} from './testing.ts';

const now = { now: () => new Date('2026-12-08T00:00:00.000Z') };

describe('research tool definitions', () => {
  it('registers exactly the 42 §13.3 tools', () => {
    const registry = createToolRegistry(createFakeServices());
    expect(registry.names).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(new Set(registry.names).size).toBe(42);
  });

  it('returns listing evidence from marketplace search', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'search_marketplace_products',
      { query: 'wall art' },
      {},
    )) as {
      status: string;
      items: Array<{ id: string; evidenceIds: string[] }>;
      evidenceIds: string[];
    };

    expect(result.status).toBe('ok');
    expect(result.items[0]).toMatchObject({ id: testListing.id, evidenceIds: ['ev-1'] });
    expect(result.evidenceIds).toContain('ev-1');
  });

  it('returns structured unsupported responses instead of inventing data', async () => {
    const registry = createToolRegistry(createFakeServices());
    const reviews = (await registry.call(
      'get_listing_reviews',
      { listingId: testListing.id },
      {},
    )) as { status: string; warnings: string[]; evidenceIds: string[] };
    const growth = (await registry.call(
      'analyze_market_growth',
      { query: 'wall art', market: 'US' },
      {},
    )) as { status: string; warnings: string[] };

    expect(reviews).toMatchObject({ status: 'unsupported', evidenceIds: [] });
    expect(reviews.warnings.length).toBeGreaterThan(0);
    expect(growth.status).toBe('insufficient_data');
    expect(growth.warnings.join(' ')).toContain('listing-observation proxy');
  });

  it('runs competition analysis over persisted listings and evidence', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'analyze_competition',
      { query: 'wall art', market: 'US' },
      {},
    )) as { status: string; evidenceIds: string[]; analysis: { listingCount: number } };

    expect(result.status).toBe('ok');
    expect(result.analysis.listingCount).toBe(1);
    expect(result.evidenceIds).toContain('ev-1');
  });

  it('computes deterministic unit economics from a supplied fee rule', async () => {
    const registry = createToolRegistry(createFakeServices(now));
    const result = (await registry.call(
      'calculate_unit_economics',
      {
        sellingPrice: 24,
        quantity: 1,
        costs: { purchaseCost: 8, packagingCost: 1, outboundShipping: 4 },
        feeRule: {
          platform: 'etsy',
          market: 'US',
          effectiveFrom: '2026-01-01T00:00:00.000Z',
          transactionFeeRate: 0.065,
          paymentFeeRate: 0.03,
          fixedPaymentFee: 0.3,
          listingFee: 0.2,
        },
      },
      {},
    )) as { status: string; result: { netProfit: number; breakEvenPrice: number } };

    expect(result.status).toBe('ok');
    expect(Number.isFinite(result.result.netProfit)).toBe(true);
    expect(result.result.breakEvenPrice).toBeGreaterThan(0);
  });

  it('requires explicit confirmation for create_research_task', async () => {
    const registry = createToolRegistry(createFakeServices());

    await expect(
      registry.call('create_research_task', { goal: 'find wall art', platforms: ['etsy'] }, {}),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const result = (await registry.call(
      'create_research_task',
      { goal: 'find wall art', platforms: ['etsy'] },
      { confirmed: true },
    )) as { status: string; task: { id: string } };

    expect(result.status).toBe('ok');
    expect(result.task.id).toBe(testCreatedTask.id);
  });

  it('renders a persisted task report without inventing sections', async () => {
    const registry = createToolRegistry(createFakeServices(now));
    const result = (await registry.call(
      'generate_research_report',
      { taskId: testTask.id },
      {},
    )) as { status: string; content: string; evidenceIds: string[] };

    expect(result.status).toBe('ok');
    expect(result.content).toContain('Wall art research');
    expect(result.evidenceIds).toContain('ev-1');
  });
});
