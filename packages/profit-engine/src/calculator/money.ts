import type { ProductCostProfile } from '@openscout/contracts';

/** Coerces a possibly missing/invalid amount to a nonnegative finite number. */
export function perUnitMoney(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Quantity used by deterministic calculations; invalid values fall back to 1. */
export function normalizeQuantity(quantity: number): number {
  return Number.isFinite(quantity) && quantity >= 1 ? Math.trunc(quantity) : 1;
}

/** All per-unit costs except platform/payment fees. */
export function sumPerUnitNonFeeCost(costs: ProductCostProfile): number {
  return (
    perUnitMoney(costs.purchaseCost) +
    perUnitMoney(costs.productionCost) +
    perUnitMoney(costs.packagingCost) +
    perUnitMoney(costs.inboundShipping) +
    perUnitMoney(costs.outboundShipping) +
    perUnitMoney(costs.advertisingCost) +
    perUnitMoney(costs.refundAllowance) +
    perUnitMoney(costs.taxCost) +
    perUnitMoney(costs.otherCosts)
  );
}

/** Product costs used by the gross-profit line (architecture §11.5). */
export function sumPerUnitGrossCost(costs: ProductCostProfile): number {
  return (
    perUnitMoney(costs.purchaseCost) +
    perUnitMoney(costs.productionCost) +
    perUnitMoney(costs.packagingCost) +
    perUnitMoney(costs.inboundShipping)
  );
}
