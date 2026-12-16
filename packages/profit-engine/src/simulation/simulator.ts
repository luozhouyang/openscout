import type { PlatformFeeRule, ProfitCalculationInput } from '@openscout/contracts';
import { roundCurrency } from '@openscout/shared';

import {
  calculateProfit,
  type ProfitCalculationResultWithDiagnostics,
} from '../calculator/calculator.ts';
import { perUnitMoney } from '../calculator/money.ts';
import type { TemuFeeProfile } from '../fee-rules/fee-rule.ts';
import { resolveFeeRule, type ResolveFeeRuleOptions } from '../fee-rules/resolver.ts';

export class TemuProfileRequiredError extends Error {
  constructor(market: string) {
    super(
      'simulateProfit: resolving a Temu market/platform scenario requires an explicit ' +
        '`temuProfile`, because the base fee rule does not declare one. ' +
        `Requested market: "${market}".`,
    );
    this.name = 'TemuProfileRequiredError';
  }
}

export type SimulationDimension =
  | 'sellingPrice'
  | 'purchaseCost'
  | 'advertisingCost'
  | 'refundRate'
  | 'exchangeRate'
  | 'market'
  | 'platform';

export interface SimulationInput {
  base: ProfitCalculationInput;
  sellingPrices?: readonly number[];
  purchaseCosts?: readonly number[];
  advertisingCosts?: readonly number[];
  /** Refund rate as a share of the selling price, clamped to 0..1. */
  refundRates?: readonly number[];
  /**
   * Revenue-side FX multiplier. Only the selling price is converted into the
   * reporting currency; product costs and fee-rule fixed fees are already in
   * that currency and are intentionally left unchanged.
   */
  exchangeRates?: readonly number[];
  markets?: readonly string[];
  platforms?: readonly string[];
  /** Resolution date for market/platform rules; defaults to the base rule's start. */
  at?: string;
  /**
   * Temu cooperation model. Required for Temu market/platform scenarios unless
   * the base rule itself declares a profile; it is never silently defaulted.
   */
  temuProfile?: TemuFeeProfile;
  /** Replace the built-in catalog with configured, verified fee rules. */
  feeRules?: readonly PlatformFeeRule[];
}

export interface SimulationScenario {
  label: string;
  input: ProfitCalculationInput;
  result: ProfitCalculationResultWithDiagnostics;
}

export interface SensitivityRow {
  dimension: SimulationDimension;
  value: number | string;
  netProfit: number;
  netMargin: number;
  requiresConfiguration: boolean;
}

export interface ProfitSimulationResult {
  base: SimulationScenario;
  scenarios: SimulationScenario[];
  sensitivity: SensitivityRow[];
  /** True when any scenario used a rule whose rates are placeholders. */
  requiresConfiguration: boolean;
}

function createScenario(label: string, input: ProfitCalculationInput): SimulationScenario {
  return {
    label,
    input,
    // Simulations surface placeholder rules instead of refusing them; every
    // scenario carries the `requiresConfiguration` diagnostic.
    result: calculateProfit(input, { allowPlaceholderFeeRules: true }),
  };
}

function clampRate(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function effectiveExchangeRate(rate: number): number {
  return Number.isFinite(rate) && rate > 0 ? rate : 1;
}

function applyExchangeRate(input: ProfitCalculationInput, rate: number): ProfitCalculationInput {
  return {
    ...input,
    sellingPrice: roundCurrency(input.sellingPrice * effectiveExchangeRate(rate)),
  };
}

function isTemuPlatform(platform: string): boolean {
  return platform.trim().toLowerCase() === 'temu';
}

function baseTemuProfile(rule: PlatformFeeRule): TemuFeeProfile | undefined {
  if (!isTemuPlatform(rule.platform) || !('profile' in rule)) {
    return undefined;
  }

  const profile = rule.profile;
  if (profile === 'fully-managed' || profile === 'semi-managed' || profile === 'local-seller') {
    return profile;
  }
  return undefined;
}

/**
 * Generates one-dimensional what-if scenarios. Every scenario is calculated by
 * `calculateProfit`; the simulator never re-implements the profit formula.
 */
export function simulateProfit(input: SimulationInput): ProfitSimulationResult {
  const baseScenario = createScenario('base', input.base);
  const scenarios: SimulationScenario[] = [baseScenario];
  const sensitivity: SensitivityRow[] = [];

  const at = input.at ?? input.base.feeRule.effectiveFrom;

  const resolutionPlatforms = new Set<string>();
  if ((input.markets?.length ?? 0) > 0) {
    resolutionPlatforms.add(input.base.feeRule.platform.trim().toLowerCase());
  }
  for (const platform of input.platforms ?? []) {
    resolutionPlatforms.add(platform.trim().toLowerCase());
  }

  const profile = input.temuProfile ?? baseTemuProfile(input.base.feeRule);
  if (resolutionPlatforms.has('temu') && profile === undefined) {
    throw new TemuProfileRequiredError(input.base.feeRule.market);
  }

  const resolverOptions: ResolveFeeRuleOptions = {
    ...(profile === undefined ? {} : { profile }),
    ...(input.feeRules === undefined ? {} : { rules: input.feeRules }),
  };

  const record = (
    dimension: SimulationDimension,
    value: number | string,
    label: string,
    next: ProfitCalculationInput,
  ): void => {
    const scenario = createScenario(label, next);
    scenarios.push(scenario);
    sensitivity.push({
      dimension,
      value,
      netProfit: scenario.result.netProfit,
      netMargin: scenario.result.netMargin,
      requiresConfiguration: scenario.result.requiresConfiguration,
    });
  };

  for (const price of input.sellingPrices ?? []) {
    record('sellingPrice', price, `sellingPrice=${price}`, {
      ...input.base,
      sellingPrice: perUnitMoney(price),
    });
  }

  for (const purchaseCost of input.purchaseCosts ?? []) {
    record('purchaseCost', purchaseCost, `purchaseCost=${purchaseCost}`, {
      ...input.base,
      costs: { ...input.base.costs, purchaseCost: perUnitMoney(purchaseCost) },
    });
  }

  for (const advertisingCost of input.advertisingCosts ?? []) {
    record('advertisingCost', advertisingCost, `advertisingCost=${advertisingCost}`, {
      ...input.base,
      costs: { ...input.base.costs, advertisingCost: perUnitMoney(advertisingCost) },
    });
  }

  for (const refundRate of input.refundRates ?? []) {
    const rate = clampRate(refundRate);
    record('refundRate', rate, `refundRate=${rate}`, {
      ...input.base,
      costs: {
        ...input.base.costs,
        refundAllowance: roundCurrency(input.base.sellingPrice * rate),
      },
    });
  }

  for (const exchangeRate of input.exchangeRates ?? []) {
    const rate = effectiveExchangeRate(exchangeRate);
    record('exchangeRate', rate, `exchangeRate=${rate}`, applyExchangeRate(input.base, rate));
  }

  for (const market of input.markets ?? []) {
    const feeRule = resolveFeeRule(input.base.feeRule.platform, market, at, resolverOptions);
    record('market', market, `market=${market}`, { ...input.base, feeRule });
  }

  for (const platform of input.platforms ?? []) {
    const feeRule = resolveFeeRule(platform, input.base.feeRule.market, at, resolverOptions);
    record('platform', platform, `platform=${platform}`, { ...input.base, feeRule });
  }

  return {
    base: baseScenario,
    scenarios,
    sensitivity,
    requiresConfiguration: scenarios.some((scenario) => scenario.result.requiresConfiguration),
  };
}
