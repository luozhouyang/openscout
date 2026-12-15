import { describe, expect, it } from 'vitest';

import { createToolRegistry } from './index.ts';
import { createFakeServices } from '../testing.ts';

describe('profit tool fee-rule assumptions', () => {
  it('surfaces default-estimate fee rule warning in unit economics output', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'calculate_unit_economics',
      {
        platform: 'etsy',
        market: 'US',
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'USD' },
      },
      {},
    )) as { warnings: string[] };
    expect(result.warnings.join(' ')).toContain('default estimate');
  });

  it('returns unsupported with requiresConfiguration instead of throwing for SG when no rule is built in', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'calculate_unit_economics',
      {
        platform: 'etsy',
        market: 'SG',
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'SGD' },
      },
      {},
    )) as { status: string; requiresConfiguration?: boolean; warnings: string[] };
    expect(result.status).toBe('unsupported');
    expect(result.requiresConfiguration).toBe(true);
    expect(result.warnings.join(' ')).toContain('fee_rule_requires_configuration');
  });

  it('notes caller-supplied costs and Temu configuration needs', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'calculate_unit_economics',
      {
        platform: 'temu',
        market: 'US',
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'USD' },
      },
      {},
    )) as { status: string; warnings: string[]; requiresConfiguration: boolean };
    expect(result.status).toBe('ok');
    expect(result.requiresConfiguration).toBe(true);
    expect(result.warnings.join(' ')).toContain('not bound to supplier quote evidence');
    expect(result.warnings.join(' ')).toContain('default estimate');
    expect(result.warnings.join(' ')).toContain('requires configuration');
  });

  it('distinguishes default-estimate warnings from requires-configuration warnings', async () => {
    const registry = createToolRegistry(createFakeServices());
    const defaultEstimate = (await registry.call(
      'calculate_unit_economics',
      {
        platform: 'etsy',
        market: 'US',
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'USD' },
      },
      {},
    )) as { warnings: string[] };
    const defaultWarning = defaultEstimate.warnings.join(' ');
    expect(defaultWarning).toContain('default estimate');
    expect(defaultWarning).not.toContain('requires configuration');

    const requiresConfig = (await registry.call(
      'calculate_unit_economics',
      {
        platform: 'temu',
        market: 'US',
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'USD' },
      },
      {},
    )) as { warnings: string[] };
    expect(requiresConfig.warnings.join(' ')).toContain('requires configuration');
    expect(requiresConfig.warnings.join(' ')).toContain('placeholder rates');
  });

  it('maps scenario-level missing fee rules in simulate_pricing to structured unsupported', async () => {
    const registry = createToolRegistry(createFakeServices());
    for (const scenario of [{ markets: ['SG'] }, { platforms: ['unknown'] }]) {
      const result = (await registry.call(
        'simulate_pricing',
        {
          platform: 'etsy',
          market: 'US',
          sellingPrice: 25,
          quantity: 1,
          costs: { purchaseCost: 8, currency: 'USD' },
          ...scenario,
        },
        {},
      )) as { status: string; requiresConfiguration?: boolean; warnings: string[] };
      const warnings = result.warnings.join(' ');
      expect(result.status).toBe('unsupported');
      expect(result.requiresConfiguration).toBe(true);
      expect(warnings).toContain('fee_rule_requires_configuration');
      expect(warnings).not.toContain('FeeRuleNotFoundError');
    }
  });

  it('returns structured unsupported when Temu platform scenarios need an explicit profile', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'simulate_pricing',
      {
        platform: 'etsy',
        market: 'US',
        platforms: ['temu'],
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'USD' },
      },
      {},
    )) as { status: string; requiresConfiguration?: boolean; warnings: string[] };
    expect(result.status).toBe('unsupported');
    expect(result.requiresConfiguration).toBe(true);
    expect(result.warnings.join(' ')).toContain('temu_profile_required');
  });

  it('returns structured unsupported responses for missing fee rules in simulate_pricing and calculate_platform_fees', async () => {
    const registry = createToolRegistry(createFakeServices());
    const simulation = (await registry.call(
      'simulate_pricing',
      {
        platform: 'etsy',
        market: 'SG',
        sellingPrice: 25,
        quantity: 1,
        costs: { purchaseCost: 8, currency: 'SGD' },
      },
      {},
    )) as { status: string; requiresConfiguration?: boolean; warnings: string[] };
    expect(simulation.status).toBe('unsupported');
    expect(simulation.requiresConfiguration).toBe(true);
    expect(simulation.warnings.join(' ')).toContain('fee_rule_requires_configuration');

    const fees = (await registry.call(
      'calculate_platform_fees',
      { platform: 'etsy', market: 'SG' },
      {},
    )) as { status: string; requiresConfiguration?: boolean; warnings: string[] };
    expect(fees.status).toBe('unsupported');
    expect(fees.requiresConfiguration).toBe(true);
    expect(fees.warnings.join(' ')).toContain('fee_rule_requires_configuration');

    const usFees = (await registry.call(
      'calculate_platform_fees',
      { platform: 'etsy', market: 'US' },
      {},
    )) as { status: string; requiresConfiguration?: boolean; warnings: string[] };
    expect(usFees.status).toBe('ok');
    expect(usFees.requiresConfiguration).toBe(false);
    expect(usFees.warnings.join(' ')).toContain('default estimate');
  });

  it('surfaces fee-rule assumptions in market profitability comparisons', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call(
      'compare_market_profitability',
      {
        platform: 'etsy',
        markets: ['US', 'SG'],
        base: {
          sellingPrice: 25,
          quantity: 1,
          costs: { purchaseCost: 8, currency: 'USD' },
        },
      },
      {},
    )) as {
      status: string;
      warnings: string[];
      comparisons: Array<{ market: string; warnings: string[] }>;
    };
    expect(result.status).toBe('ok');
    expect(result.warnings.join(' ')).toContain('default estimate');
    expect(result.warnings.join(' ')).toContain('fee_rule_requires_configuration');
    const us = result.comparisons.find((comparison) => comparison.market === 'US');
    expect(us?.warnings.join(' ')).toContain('default estimate');
  });
});
