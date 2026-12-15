import {
  createInProcessClient,
  createToolRegistry,
  type InProcessMcpClient,
  type McpToolDefinition,
} from '@product-scout/mcp-server';
import { afterEach, describe, expect, it } from 'vitest';

import {
  EXPECTED_TOOL_NAMES,
  createFakeServices,
  testCreatedTask,
  testListing,
} from '../../packages/mcp-server/src/testing.ts';

interface ExecutableTool {
  description?: string;
  execute?: (input: unknown, options: { toolCallId: string }) => Promise<unknown>;
}

interface ResultWithEvidence {
  status: string;
  evidenceIds: string[];
  warnings: string[];
}

const INVALID_INPUT = { code: 'INVALID_INPUT' } as const;

const ECONOMICS_INPUT = {
  sellingPrice: 24,
  quantity: 1,
  costs: {
    purchaseCost: 8,
    packagingCost: 1,
    outboundShipping: 4,
  },
  feeRule: {
    platform: 'etsy',
    market: 'US',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    transactionFeeRate: 0.065,
    paymentFeeRate: 0.03,
    fixedPaymentFee: 0.3,
    listingFee: 0.2,
  },
} as const;

let client: InProcessMcpClient | undefined;

afterEach(async () => {
  await client?.close();
  client = undefined;
});

async function createClient(): Promise<{
  client: InProcessMcpClient;
  definitions: McpToolDefinition[];
  toolSet: Record<string, ExecutableTool>;
}> {
  const created = await createInProcessClient(createFakeServices());
  client = created;
  const toolSet = (await created.tools()) as unknown as Record<string, ExecutableTool>;
  return { client: created, definitions: created.definitions, toolSet };
}

async function callTool(
  toolSet: Record<string, ExecutableTool>,
  name: string,
  input: unknown,
): Promise<unknown> {
  const definition = toolSet[name];
  if (definition === undefined || definition.execute === undefined) {
    throw new Error(`tool ${name} is not executable`);
  }
  return definition.execute(input, { toolCallId: `test-${name}` });
}

describe('in-process MCP tool set', () => {
  it('exposes exactly the 42 research tools through the AI SDK adapter', async () => {
    const { definitions, toolSet } = await createClient();

    expect(definitions.map((definition) => definition.name)).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(Object.keys(toolSet)).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(new Set(definitions.map((definition) => definition.name)).size).toBe(42);
    expect(definitions.every((definition) => definition.input !== undefined)).toBe(true);
    expect(definitions.every((definition) => definition.output !== undefined)).toBe(true);
    expect(
      definitions.filter((definition) => definition.mutates).map((definition) => definition.name),
    ).toEqual([
      'create_research_task',
      'start_research',
      'cancel_research',
      'merge_products',
      'promote_opportunity_to_product',
    ]);
  });

  it('rejects invalid input through the same Zod schemas the model sees', async () => {
    const { toolSet } = await createClient();

    await expect(callTool(toolSet, 'search_marketplace_products', {})).rejects.toMatchObject(
      INVALID_INPUT,
    );
    await expect(
      callTool(toolSet, 'search_marketplace_products', { query: 42 }),
    ).rejects.toMatchObject(INVALID_INPUT);
    await expect(
      callTool(toolSet, 'calculate_platform_fees', { platform: '', market: 'US' }),
    ).rejects.toMatchObject(INVALID_INPUT);
    await expect(callTool(toolSet, 'get_listing_detail', { listingId: '' })).rejects.toMatchObject(
      INVALID_INPUT,
    );
  });

  it('returns evidence ids on successful read-only tool results', async () => {
    const { toolSet } = await createClient();

    const search = (await callTool(toolSet, 'search_marketplace_products', {
      query: 'wall art',
    })) as ResultWithEvidence & { items: Array<{ id: string; evidenceIds: string[] }> };
    expect(search.status).toBe('ok');
    expect(search.evidenceIds).toContain('ev-1');
    expect(search.items[0]?.evidenceIds).toContain('ev-1');

    const detail = (await callTool(toolSet, 'get_listing_detail', {
      listingId: testListing.id,
    })) as ResultWithEvidence;
    expect(detail.evidenceIds).toContain('ev-1');

    const observations = (await callTool(toolSet, 'get_listing_observations', {
      listingId: testListing.id,
    })) as ResultWithEvidence;
    expect(observations.evidenceIds).toContain('ev-1');

    const competition = (await callTool(toolSet, 'analyze_competition', {
      query: 'wall art',
      market: 'US',
    })) as ResultWithEvidence;
    expect(competition.status).toBe('ok');
    expect(competition.evidenceIds).toContain('ev-1');

    // Even a successful tool with no source evidence reports the field
    // explicitly instead of omitting it or synthesizing an id.
    const economics = (await callTool(
      toolSet,
      'calculate_unit_economics',
      ECONOMICS_INPUT,
    )) as ResultWithEvidence & { result: { netProfit: number } };
    expect(economics.status).toBe('ok');
    expect(economics.evidenceIds).toEqual([]);
    expect(Number.isFinite(economics.result.netProfit)).toBe(true);
  });

  it('returns structured unsupported responses instead of inventing data', async () => {
    const { toolSet } = await createClient();

    const reviews = (await callTool(toolSet, 'get_listing_reviews', {
      listingId: testListing.id,
    })) as ResultWithEvidence;
    expect(reviews.status).toBe('unsupported');
    expect(reviews.warnings.length).toBeGreaterThan(0);
    expect(reviews.evidenceIds).toEqual([]);

    const growth = (await callTool(toolSet, 'analyze_market_growth', {
      query: 'wall art',
      market: 'US',
    })) as ResultWithEvidence;
    expect(growth.status).toBe('insufficient_data');
    expect(growth.warnings.join(' ')).toContain('listing-observation proxy');
    expect(growth.evidenceIds).toEqual([]);
  });

  it('runs the confirmed mutating tool but the registry rejects it unconfirmed', async () => {
    const { toolSet } = await createClient();

    // The AI SDK adapter sets `confirmed: true` after its approval policy has
    // approved the call, so executing here models an approved mutation.
    const created = (await callTool(toolSet, 'create_research_task', {
      goal: 'find wall art',
      platforms: ['etsy'],
    })) as { status: string; task: { id: string } };
    expect(created.status).toBe('ok');
    expect(created.task.id).toBe(testCreatedTask.id);

    const registry = createToolRegistry(createFakeServices());
    await expect(
      registry.call('create_research_task', { goal: 'find wall art', platforms: ['etsy'] }, {}),
    ).rejects.toMatchObject(INVALID_INPUT);

    const confirmed = (await registry.call(
      'create_research_task',
      { goal: 'find wall art', platforms: ['etsy'] },
      { confirmed: true },
    )) as { status: string; task: { id: string } };
    expect(confirmed.status).toBe('ok');
    expect(confirmed.task.id).toBe(testCreatedTask.id);
  });

  it('rejects unknown tools and sanitizes unknown failures', async () => {
    const { toolSet } = await createClient();
    const registry = createToolRegistry(createFakeServices());

    await expect(registry.call('not_a_tool', {}, {})).rejects.toMatchObject({
      code: 'AGENT_ERROR',
    });

    const failing = createToolRegistry(
      createFakeServices({
        listings: {
          findById: () => {
            throw new Error('database password=secret');
          },
          search: () => {
            throw new Error('database password=secret');
          },
        },
      }),
    );

    await expect(
      failing.call('get_listing_detail', { listingId: testListing.id }, {}),
    ).rejects.toMatchObject({
      code: 'AGENT_ERROR',
      message: 'Tool "get_listing_detail" failed',
    });
    expect(toolSet).toBeDefined();
  });
});
