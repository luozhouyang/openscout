import type { PlatformFeeRule, ProductCostProfile } from '@openscout/contracts';
import { roundCurrency } from '@openscout/shared';

import { resolveEffectiveFeeModel } from '../fee-rules/fee-rule.ts';
import { normalizeQuantity, sumPerUnitNonFeeCost } from './money.ts';

export interface BreakEvenInput {
  costs: ProductCostProfile;
  feeRule: PlatformFeeRule;
  quantity: number;
}

/**
 * Price at which net profit is zero:
 *
 *   (perUnitNonFeeCost + fixedPaymentFee + listingFee / quantity)
 *     / (1 - percentageFeeRate)
 *
 * Explicit per-unit platform/payment fees replace the corresponding rule
 * component. If percentage fees consume the whole price (denominator <= 0),
 * no finite break-even price exists and 0 is returned instead of Infinity/NaN.
 *
 * This helper does not enforce `requiresConfiguration`; prefer `calculateProfit`
 * for decision-facing results that must reject placeholder rules.
 */
export function calculateBreakEvenPrice(input: BreakEvenInput): number {
  const quantity = normalizeQuantity(input.quantity);
  const model = resolveEffectiveFeeModel(input.costs, input.feeRule);
  const perUnitNonFeeCost = sumPerUnitNonFeeCost(input.costs);

  let numerator = perUnitNonFeeCost;
  if (model.usesRulePlatformFees) {
    numerator += model.listingFee / quantity;
  } else {
    numerator += model.platformFeeOverridePerUnit ?? 0;
  }

  if (model.usesRulePaymentFees) {
    numerator += model.fixedPaymentFee;
  } else {
    numerator += model.paymentFeeOverridePerUnit ?? 0;
  }

  const denominator = 1 - model.percentageFeeRate;
  if (denominator <= 0) {
    return 0;
  }

  return Math.max(0, roundCurrency(numerator / denominator));
}
