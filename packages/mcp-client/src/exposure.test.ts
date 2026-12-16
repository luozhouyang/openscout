import type { McpServerConfig } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { GLOBAL_EXTERNAL_TOOL_BUDGET, planExposure } from './exposure.ts';

function server(overrides: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: 'ss',
    name: 'SellerSprite',
    enabled: true,
    transport: 'http',
    url: 'https://mcp.sellersprite.com/mcp',
    headers: {},
    secretHeaders: [],
    toolAllowlist: [],
    toolDenylist: [],
    toolPolicies: {},
    approvalMode: 'manual',
    maxExposedTools: 20,
    connectTimeoutMs: 5000,
    toolTimeoutMs: 30000,
    maxCallsPerRun: 20,
    requestsPerMinute: 40,
    ...overrides,
  };
}

const TOOLS = [
  'get_listing',
  'list_products',
  'search_products',
  'delete_something',
  'asin_detail',
  'keepa_trend',
  'zzz_unknown',
];

describe('planExposure', () => {
  it('respects the per-server tool budget', () => {
    const plan = planExposure(
      [server({ maxExposedTools: 3 })],
      [{ serverId: 'ss', toolNames: TOOLS }],
    );

    expect(plan.entries).toHaveLength(3);
    expect(plan.excluded).toHaveLength(TOOLS.length - 3);
  });

  it('prefers read-only tools, then mutating, then unknown', () => {
    const plan = planExposure(
      [server({ maxExposedTools: 3 })],
      [{ serverId: 'ss', toolNames: TOOLS }],
    );

    expect(plan.entries.map((entry) => entry.originalName)).toEqual([
      'get_listing',
      'list_products',
      'search_products',
    ]);
    expect(plan.entries.map((entry) => entry.classification)).toEqual([
      'read-only',
      'read-only',
      'read-only',
    ]);
  });

  it('ranks unknown last', () => {
    const plan = planExposure(
      [server({ maxExposedTools: 40 })],
      [{ serverId: 'ss', toolNames: TOOLS }],
    );

    expect(plan.entries.map((entry) => entry.classification)).toEqual([
      'read-only',
      'read-only',
      'read-only',
      'mutating',
      'unknown',
      'unknown',
      'unknown',
    ]);
  });

  it('drops denylisted tools even when they rank first', () => {
    const plan = planExposure(
      [server({ toolDenylist: ['get_listing'], maxExposedTools: 2 })],
      [{ serverId: 'ss', toolNames: TOOLS }],
    );

    expect(plan.entries.map((entry) => entry.originalName)).not.toContain('get_listing');
  });

  it('honours a non-empty allowlist', () => {
    const plan = planExposure(
      [server({ toolAllowlist: ['asin_detail'], maxExposedTools: 5 })],
      [{ serverId: 'ss', toolNames: TOOLS }],
    );

    expect(plan.entries.map((entry) => entry.originalName)).toEqual(['asin_detail']);
    expect(plan.entries[0]?.classification).toBe('unknown');
  });

  it('enforces the global budget across servers', () => {
    const many = Array.from({ length: 30 }, (_, index) => `get_item_${index}`);

    const plan = planExposure(
      [server({ id: 'a', maxExposedTools: 20 }), server({ id: 'b', maxExposedTools: 20 })],
      [
        { serverId: 'a', toolNames: many },
        { serverId: 'b', toolNames: many },
      ],
    );

    expect(plan.entries).toHaveLength(GLOBAL_EXTERNAL_TOOL_BUDGET);
    expect(plan.overBudget).toBe(true);
  });

  it('ignores disabled servers', () => {
    const plan = planExposure([server({ enabled: false })], [{ serverId: 'ss', toolNames: TOOLS }]);

    expect(plan.entries).toHaveLength(0);
  });

  it('marks excluded tools with the reason', () => {
    const plan = planExposure(
      [server({ maxExposedTools: 1 })],
      [{ serverId: 'ss', toolNames: TOOLS }],
    );

    const excluded = plan.excluded.find((entry) => entry.originalName === 'delete_something');
    expect(excluded?.reason).toBe('budget');
  });
});
