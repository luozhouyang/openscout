import { describe, expect, it } from 'vitest';

import { createFakeServices, EXPECTED_TOOL_NAMES } from './testing.ts';
import { createResearchToolDefinitions, createToolRegistry } from './tools/index.ts';
import { CORE_TOOL_NAMES, resolveToolset } from './toolset.ts';

const REQUIRED_CORE_NAMES = [
  'start_research',
  'get_research_task',
  'get_research_context',
  'check_research',
  'note_finding',
  'finalize_research',
  'cancel_research',
  'search_marketplace_products',
  'get_listing_detail',
  'get_listing_observations',
  'search_trend_keywords',
  'get_keyword_trends',
  'discover_emerging_niches',
  'analyze_competition',
  'calculate_unit_economics',
] as const;

describe('tool-surface budget', () => {
  it('defines exactly the 15 required core tools', () => {
    expect(CORE_TOOL_NAMES).toHaveLength(15);
    expect(new Set(CORE_TOOL_NAMES).size).toBe(15);
    expect([...CORE_TOOL_NAMES]).toEqual([...REQUIRED_CORE_NAMES]);
  });

  it('keeps the evidence-first research tools inside the 15-tool core surface', () => {
    for (const name of [
      'start_research',
      'get_research_context',
      'check_research',
      'note_finding',
      'finalize_research',
    ]) {
      expect(CORE_TOOL_NAMES).toContain(name);
    }
    expect(CORE_TOOL_NAMES).toHaveLength(15);
    expect(EXPECTED_TOOL_NAMES).toHaveLength(37);
  });

  it('keeps the full budget at all 37 tools', () => {
    const definitions = createResearchToolDefinitions(createFakeServices());
    const full = resolveToolset('full', definitions);
    expect(full.map((definition) => definition.name)).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(full).toHaveLength(37);
  });

  it('filters the registry down to the core budget and hides non-core tools', async () => {
    const services = createFakeServices();
    const definitions = createResearchToolDefinitions(services);
    const core = resolveToolset('core', definitions);
    expect(core).toHaveLength(15);
    expect(new Set(core.map((definition) => definition.name))).toEqual(new Set(CORE_TOOL_NAMES));

    const registry = createToolRegistry(services, { toolset: 'core' });
    expect(registry.names).toHaveLength(15);
    expect(new Set(registry.names)).toEqual(new Set(CORE_TOOL_NAMES));
    expect(registry.get('get_seller_detail')).toBeUndefined();
    await expect(registry.call('get_seller_detail', { sellerId: 's1' }, {})).rejects.toMatchObject({
      code: 'AGENT_ERROR',
    });
  });

  it('still exposes the full registry by default', () => {
    const registry = createToolRegistry(createFakeServices());
    expect(registry.names).toEqual([...EXPECTED_TOOL_NAMES]);
    expect(registry.names).toHaveLength(37);
  });
});
