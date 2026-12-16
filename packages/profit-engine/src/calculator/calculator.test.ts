import { describe, expect, it } from 'vitest';

import type { PlatformFeeRule } from '@openscout/contracts';

import { FeeRuleRequiresConfigurationError, type TemuFeeRule } from '../fee-rules/fee-rule.ts';
import {
  FeeRuleNotFoundError,
  resolveFeeRule,
  resolveFeeRuleWithDetails,
} from '../fee-rules/resolver.ts';
import { calculateProfit } from './calculator.ts';

const costs = {
  purchaseCost: 5,
  productionCost: 0,
  packagingCost: 0.5,
  inboundShipping: 1,
  outboundShipping: 2,
  platformFees: 0,
  paymentFees: 0,
  advertisingCost: 0,
  refundAllowance: 0,
  taxCost: 0,
  otherCosts: 0,
  currency: 'USD',
};

const feeRule = {
  platform: 'etsy',
  market: 'US',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  transactionFeeRate: 0.065,
  paymentFeeRate: 0.03,
  fixedPaymentFee: 0.25,
  listingFee: 0.2,
};

describe('calculateProfit', () => {
  it('calculates revenue, fees and net margin deterministically', () => {
    const result = calculateProfit({ sellingPrice: 20, quantity: 1, costs, feeRule });
    expect(result.revenue).toBe(20);
    expect(result.netProfit).toBeCloseTo(20 - 8.5 - 1.9 - 0.45, 2);
    expect(result.netMargin).toBeCloseTo(result.netProfit / result.revenue, 4);
  });

  it('caps loss and returns negative margin', () => {
    const result = calculateProfit({
      sellingPrice: 5,
      quantity: 1,
      costs: { ...costs, purchaseCost: 20 },
      feeRule,
    });
    expect(result.netProfit).toBeLessThan(0);
    expect(result.netMargin).toBeLessThan(0);
  });

  it('handles zero revenue without NaN', () => {
    const result = calculateProfit({ sellingPrice: 0, quantity: 1, costs, feeRule });
    expect(result.netMargin).toBe(0);
    expect(Number.isNaN(result.breakEvenPrice)).toBe(false);
  });

  it('returns the price at which net profit is approximately zero', () => {
    const base = calculateProfit({ sellingPrice: 20, quantity: 1, costs, feeRule });
    expect(base.breakEvenPrice).toBeCloseTo(8.95 / (1 - 0.095), 2);

    const atBreakEven = calculateProfit({
      sellingPrice: base.breakEvenPrice,
      quantity: 1,
      costs,
      feeRule,
    });
    expect(Math.abs(atBreakEven.netProfit)).toBeLessThan(0.02);
  });

  it('uses explicit per-unit fees instead of fee-rule rates', () => {
    const result = calculateProfit({
      sellingPrice: 20,
      quantity: 2,
      costs: { ...costs, platformFees: 1, paymentFees: 0.5 },
      feeRule,
    });
    // 2 * (1 + 0.5) in explicit fees, no percentage/fixed/listing fees.
    expect(result.netProfit).toBeCloseTo((20 - 8.5 - 1.5) * 2, 2);
    expect(result.breakEvenPrice).toBeCloseTo(8.5 + 1.5, 2);
  });

  it('only overrides the fee component that has an explicit value', () => {
    const result = calculateProfit({
      sellingPrice: 20,
      quantity: 1,
      costs: { ...costs, paymentFees: 0.5 },
      feeRule,
    });
    // platform: 20 * 6.5% + 0.20 listing; payment: explicit 0.50.
    expect(result.netProfit).toBeCloseTo(20 - 8.5 - 1.3 - 0.2 - 0.5, 2);
  });

  it('applies the fixed payment fee per unit and the listing fee once per order', () => {
    const result = calculateProfit({ sellingPrice: 20, quantity: 3, costs, feeRule });

    // revenue 60; non-fee 25.50; transaction 3.90; payment 1.80; fixed 0.75; listing 0.20.
    expect(result.revenue).toBe(60);
    expect(result.totalVariableCost).toBeCloseTo(25.5 + 3.9 + 1.8 + 0.75 + 0.2, 2);
    expect(result.netProfit).toBeCloseTo(60 - 25.5 - 3.9 - 1.8 - 0.75 - 0.2, 2);
  });

  it('divides the one-time listing fee across quantity at break-even', () => {
    const result = calculateProfit({ sellingPrice: 20, quantity: 3, costs, feeRule });
    expect(result.breakEvenPrice).toBeCloseTo((8.5 + 0.25 + 0.2 / 3) / (1 - 0.095), 2);
  });

  it('keeps fixed payment fees when only the platform component is overridden', () => {
    const result = calculateProfit({
      sellingPrice: 20,
      quantity: 2,
      costs: { ...costs, platformFees: 1 },
      feeRule,
    });
    // non-fee 17; platform explicit 2.00; payment 1.20; fixed 0.50; no listing.
    expect(result.netProfit).toBeCloseTo(40 - 17 - 2 - 1.2 - 0.5, 2);
    expect(result.breakEvenPrice).toBeCloseTo((8.5 + 1 + 0.25) / (1 - 0.03), 2);
  });

  it('includes referral fees in the percentage rate', () => {
    const result = calculateProfit({
      sellingPrice: 20,
      quantity: 1,
      costs,
      feeRule: { ...feeRule, referralFeeRate: 0.02 },
    });
    // 20 * (6.5% + 3% + 2%) + 0.25 + 0.20.
    expect(result.netProfit).toBeCloseTo(20 - 8.5 - 2.3 - 0.25 - 0.2, 2);
  });

  it('returns the zero sentinel when percentage fees make break-even unreachable', () => {
    const result = calculateProfit({
      sellingPrice: 20,
      quantity: 1,
      costs,
      feeRule: { ...feeRule, transactionFeeRate: 1 },
    });
    expect(result.breakEvenPrice).toBe(0);
    expect(Number.isFinite(result.breakEvenPrice)).toBe(true);
    expect(Number.isNaN(result.netProfit)).toBe(false);
  });

  it('sanitizes invalid inputs without producing NaN', () => {
    const result = calculateProfit({
      sellingPrice: Number.NaN,
      quantity: Number.NaN,
      costs,
      feeRule,
    });
    expect(result.revenue).toBe(0);
    expect(result.netMargin).toBe(0);
    expect(Number.isNaN(result.netProfit)).toBe(false);
    expect(Number.isNaN(result.breakEvenPrice)).toBe(false);
  });

  it('refuses placeholder fee rules unless explicitly allowed', () => {
    const temuRule = resolveFeeRule('temu', 'US', '2026-06-01T00:00:00.000Z');

    expect(() =>
      calculateProfit({ sellingPrice: 20, quantity: 1, costs, feeRule: temuRule }),
    ).toThrow(FeeRuleRequiresConfigurationError);

    const allowed = calculateProfit(
      { sellingPrice: 20, quantity: 1, costs, feeRule: temuRule },
      { allowPlaceholderFeeRules: true },
    );
    expect(allowed.requiresConfiguration).toBe(true);
    expect(allowed.warnings).toHaveLength(1);
    expect(allowed.warnings[0]?.code).toBe('fee-rule-requires-configuration');
    expect(allowed.warnings[0]?.platform).toBe('temu');

    const etsy = calculateProfit({ sellingPrice: 20, quantity: 1, costs, feeRule });
    expect(etsy.requiresConfiguration).toBe(false);
    expect(etsy.warnings).toEqual([]);
  });
});

describe('resolveFeeRule', () => {
  it('selects the latest rule effective at the given date', () => {
    const rule = resolveFeeRule('etsy', 'US', '2026-06-01T00:00:00.000Z');
    expect(rule.effectiveFrom).toBe('2026-01-01T00:00:00.000Z');
  });

  it('selects the previous version before the current rule starts', () => {
    const rule = resolveFeeRule('etsy', 'US', '2025-06-01T00:00:00.000Z');
    expect(rule.effectiveFrom).toBe('2024-01-01T00:00:00.000Z');
  });

  it('never returns an Etsy rule for Temu', () => {
    const rule = resolveFeeRule('temu', 'US', '2026-06-01T00:00:00.000Z');
    expect(rule.platform).toBe('temu');
    expect(rule.sourceUrl).not.toContain('etsy.com');
  });

  it('selects explicit Temu cooperation profiles', () => {
    const fullyManaged = resolveFeeRule('temu', 'US', '2026-06-01T00:00:00.000Z', {
      profile: 'fully-managed',
    }) as TemuFeeRule;
    const localSeller = resolveFeeRule('temu', 'US', '2026-06-01T00:00:00.000Z', {
      profile: 'local-seller',
    }) as TemuFeeRule;

    expect(fullyManaged.profile).toBe('fully-managed');
    expect(fullyManaged.fulfillmentModel).toBe('platform-fulfilled');
    expect(fullyManaged.requiresConfiguration).toBe(true);
    expect(localSeller.profile).toBe('local-seller');
    expect(localSeller.fulfillmentModel).toBe('seller-fulfilled');
  });

  it('rejects unknown platforms and periods without a rule', () => {
    expect(() => resolveFeeRule('amazon', 'US', '2026-06-01T00:00:00.000Z')).toThrow(
      FeeRuleNotFoundError,
    );
    expect(() => resolveFeeRule('etsy', 'US', '2020-01-01T00:00:00.000Z')).toThrow(
      FeeRuleNotFoundError,
    );
  });

  it('resolves DB-backed Temu rules that do not declare a profile', () => {
    const dbRule: PlatformFeeRule = {
      platform: 'temu',
      market: 'US',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
      referralFeeRate: 0.1,
      sourceUrl: 'https://example.com/temu-fees',
      verifiedAt: '2026-02-01T00:00:00.000Z',
    };

    const rule = resolveFeeRule('temu', 'US', '2026-06-01T00:00:00.000Z', {
      rules: [dbRule],
      profile: 'semi-managed',
    });
    expect(rule).toEqual(dbRule);

    const details = resolveFeeRuleWithDetails('temu', 'US', '2026-06-01T00:00:00.000Z', {
      rules: [dbRule],
      profile: 'semi-managed',
    });
    expect(details.requiresConfiguration).toBe(false);
    expect(details.confidence).toBeUndefined();
  });

  it('surfaces requiresConfiguration and confidence in detailed resolution', () => {
    const temu = resolveFeeRuleWithDetails('temu', 'US', '2026-06-01T00:00:00.000Z', {
      profile: 'fully-managed',
    });
    expect(temu.requiresConfiguration).toBe(true);
    expect(temu.confidence).toBe('default-estimate');

    const etsy = resolveFeeRuleWithDetails('etsy', 'US', '2026-06-01T00:00:00.000Z');
    expect(etsy.requiresConfiguration).toBe(false);
    expect(etsy.confidence).toBe('default-estimate');
  });
});
