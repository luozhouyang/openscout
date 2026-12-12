import { describe, expect, it } from 'vitest';

import type { Skill } from './loader.ts';
import { BUILTIN_SKILLS } from './loader.ts';
import { SkillRegistry } from './registry.ts';

function skill(name: string): Skill {
  return {
    name,
    description: name,
    version: '1',
    tools: [],
    content: `# ${name}`,
    warnings: [],
  };
}

describe('SkillRegistry', () => {
  it('resolves a core skill and the platform skill', () => {
    const registry = new SkillRegistry(BUILTIN_SKILLS);

    expect(registry.resolve('product-discovery', 'etsy').map((entry) => entry.name)).toEqual([
      'product-discovery',
      'etsy-marketplace-research',
    ]);
    expect(registry.resolve('market-validation', 'TEMU').map((entry) => entry.name)).toEqual([
      'market-validation',
      'temu-marketplace-research',
    ]);
  });

  it('combines profit, competition and entry for market entry', () => {
    const registry = new SkillRegistry(BUILTIN_SKILLS);

    expect(registry.resolve('market-entry-strategy', 'etsy').map((entry) => entry.name)).toEqual([
      'product-profitability',
      'competition-analysis',
      'market-entry-strategy',
      'etsy-marketplace-research',
    ]);
  });

  it('returns only the core skill for an unknown platform', () => {
    const registry = new SkillRegistry(BUILTIN_SKILLS);

    expect(registry.resolve('product-discovery', 'walmart').map((entry) => entry.name)).toEqual([
      'product-discovery',
    ]);
    expect(registry.resolve('product-discovery').map((entry) => entry.name)).toEqual([
      'product-discovery',
    ]);
  });

  it('returns an empty list for an unknown task type without throwing', () => {
    const registry = new SkillRegistry(BUILTIN_SKILLS);

    expect(registry.resolve('not-a-task', 'etsy')).toEqual([]);
  });

  it('skips missing skills instead of failing resolution', () => {
    const registry = new SkillRegistry([
      skill('product-profitability'),
      skill('market-entry-strategy'),
    ]);

    expect(registry.resolve('market-entry-strategy').map((entry) => entry.name)).toEqual([
      'product-profitability',
      'market-entry-strategy',
    ]);
  });

  it('supports short aliases and returns skills without duplicates', () => {
    const registry = new SkillRegistry([...BUILTIN_SKILLS, skill('etsy-marketplace-research')]);

    expect(registry.resolve('entry', 'etsy').map((entry) => entry.name)).toEqual([
      'product-profitability',
      'competition-analysis',
      'market-entry-strategy',
      'etsy-marketplace-research',
    ]);
    expect(registry.resolve('discovery').map((entry) => entry.name)).toEqual(['product-discovery']);
  });
});
