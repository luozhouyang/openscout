import { z } from 'zod';

import {
  CurrencySchema,
  IdSchema,
  IsoDateSchema,
  NonNegativeNumberSchema,
  PositiveIntSchema,
  UrlSchema,
} from '../schemas/primitives.ts';

export const ProductCostProfileSchema = z.object({
  productId: IdSchema.optional(),
  purchaseCost: NonNegativeNumberSchema,
  productionCost: NonNegativeNumberSchema,
  packagingCost: NonNegativeNumberSchema,
  inboundShipping: NonNegativeNumberSchema,
  outboundShipping: NonNegativeNumberSchema,
  platformFees: NonNegativeNumberSchema,
  paymentFees: NonNegativeNumberSchema,
  advertisingCost: NonNegativeNumberSchema,
  refundAllowance: NonNegativeNumberSchema,
  taxCost: NonNegativeNumberSchema,
  otherCosts: NonNegativeNumberSchema,
  currency: CurrencySchema,
});

export type ProductCostProfile = z.infer<typeof ProductCostProfileSchema>;

export const PlatformFeeRuleSchema = z.object({
  platformId: z.string().min(1),
  marketId: z.string().min(1),
  effectiveFrom: IsoDateSchema,
  effectiveTo: IsoDateSchema.optional(),
  transactionFeeRate: z.number().nonnegative().optional(),
  paymentFeeRate: z.number().nonnegative().optional(),
  fixedPaymentFee: NonNegativeNumberSchema.optional(),
  listingFee: NonNegativeNumberSchema.optional(),
  referralFeeRate: z.number().nonnegative().optional(),
  advertisingFeeModel: z.string().optional(),
  sourceUrl: UrlSchema.optional(),
  verifiedAt: IsoDateSchema.optional(),
});

export type PlatformFeeRule = z.infer<typeof PlatformFeeRuleSchema>;

export const ProfitCalculationInputSchema = z.object({
  sellingPrice: NonNegativeNumberSchema,
  quantity: PositiveIntSchema,
  costs: ProductCostProfileSchema,
  feeRule: PlatformFeeRuleSchema,
  /**
   * Provenance for a purchase cost taken from a supplier quote. Only set while
   * the cost still comes from that quote, so the margin stays attributable.
   * Persisted inside the scenario input JSON; old scenarios stay valid.
   */
  quoteId: IdSchema.optional(),
  quoteEvidenceId: IdSchema.optional(),
});

export type ProfitCalculationInput = z.infer<typeof ProfitCalculationInputSchema>;

export const ProfitCalculationResultSchema = z.object({
  revenue: NonNegativeNumberSchema,
  totalVariableCost: NonNegativeNumberSchema,
  grossProfit: z.number(),
  netProfit: z.number(),
  grossMargin: z.number(),
  netMargin: z.number(),
  breakEvenPrice: NonNegativeNumberSchema,
  breakEvenQuantity: NonNegativeNumberSchema.optional(),
});

export type ProfitCalculationResult = z.infer<typeof ProfitCalculationResultSchema>;

export const ProfitPaybackInputSchema = z.object({
  netProfitPerUnit: z.number(),
  purchaseCostPerUnit: NonNegativeNumberSchema,
  fixedCosts: NonNegativeNumberSchema,
  minimumOrderQuantity: PositiveIntSchema,
  expectedMonthlyUnits: z.number().positive().optional(),
  currency: CurrencySchema,
  /** Explicit display-only assumption; never used to change the calculation currency. */
  reportingExchangeRate: z.number().positive().optional(),
});

export type ProfitPaybackInput = z.infer<typeof ProfitPaybackInputSchema>;

export const ProfitPaybackResultSchema = z.object({
  breakEvenUnits: NonNegativeNumberSchema.optional(),
  inventoryInvestment: NonNegativeNumberSchema,
  totalUpfrontCost: NonNegativeNumberSchema,
  reportingTotalUpfrontCost: NonNegativeNumberSchema.optional(),
  paybackMonths: NonNegativeNumberSchema.optional(),
  warnings: z.array(z.string()),
  assumptions: z.array(z.string()),
  method: z.literal('unit_economics_payback_v1'),
});

export type ProfitPaybackResult = z.infer<typeof ProfitPaybackResultSchema>;

export const ProfitScenarioSchema = z.object({
  id: IdSchema,
  productId: IdSchema.optional(),
  name: z.string().min(1),
  input: ProfitCalculationInputSchema,
  result: ProfitCalculationResultSchema,
  createdAt: IsoDateSchema,
});

export type ProfitScenario = z.infer<typeof ProfitScenarioSchema>;
