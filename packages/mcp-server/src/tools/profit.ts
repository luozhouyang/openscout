import { PlatformFeeRuleSchema } from '@product-scout/contracts';
import { feeRuleConfidence, feeRuleRequiresConfiguration } from '@product-scout/core';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import { notFound, recordArtifact, resultSchema, uniqueStrings } from './helpers.ts';

const costProfileInputSchema = z.object({
  productId: z.string().min(1).optional(),
  purchaseCost: z.number().nonnegative().default(0),
  productionCost: z.number().nonnegative().default(0),
  packagingCost: z.number().nonnegative().default(0),
  inboundShipping: z.number().nonnegative().default(0),
  outboundShipping: z.number().nonnegative().default(0),
  platformFees: z.number().nonnegative().default(0),
  paymentFees: z.number().nonnegative().default(0),
  advertisingCost: z.number().nonnegative().default(0),
  refundAllowance: z.number().nonnegative().default(0),
  taxCost: z.number().nonnegative().default(0),
  otherCosts: z.number().nonnegative().default(0),
  currency: z.string().length(3).toUpperCase().default('USD'),
});

const economicsObjectSchema = z.object({
  sellingPrice: z.number().nonnegative(),
  quantity: z.number().int().positive().default(1),
  costs: costProfileInputSchema,
  feeRule: PlatformFeeRuleSchema.optional(),
  platform: z.string().min(1).optional(),
  market: z.string().min(1).optional(),
  at: z.string().min(1).optional(),
  researchId: z.string().min(1).optional(),
});

const economicsInputSchema = economicsObjectSchema.refine(
  (input) =>
    input.feeRule !== undefined || (input.platform !== undefined && input.market !== undefined),
  { message: 'provide feeRule or both platform and market' },
);

const feeRuleSummarySchema = z.object({
  platform: z.string(),
  market: z.string(),
  effectiveFrom: z.string(),
  effectiveTo: z.string().optional(),
  transactionFeeRate: z.number().optional(),
  paymentFeeRate: z.number().optional(),
  fixedPaymentFee: z.number().optional(),
  listingFee: z.number().optional(),
  referralFeeRate: z.number().optional(),
  advertisingFeeModel: z.string().optional(),
  sourceUrl: z.string().optional(),
  verifiedAt: z.string().optional(),
});

const profitResultSchema = z.object({
  revenue: z.number(),
  totalVariableCost: z.number(),
  grossProfit: z.number(),
  netProfit: z.number(),
  grossMargin: z.number(),
  netMargin: z.number(),
  breakEvenPrice: z.number(),
});

const analysisSchema = z.record(z.string(), z.unknown());

type EconomicsInput = z.infer<typeof economicsInputSchema>;
type FeeRule = z.infer<typeof PlatformFeeRuleSchema>;
type CalculationInputLike = {
  sellingPrice: number;
  quantity: number;
  costs: EconomicsInput['costs'];
};

function nowIso(services: McpServices): string {
  return (services.now ?? (() => new Date()))().toISOString();
}

function isFeeRuleNotFound(error: unknown): boolean {
  return error instanceof Error && error.name === 'FeeRuleNotFoundError';
}

function isTemuProfileRequiredError(error: unknown): boolean {
  return error instanceof Error && error.name === 'TemuProfileRequiredError';
}

function missingFeeRuleMessage(platform: string, market: string): string {
  return `fee_rule_requires_configuration: no built-in fee rule for ${platform}/${market}; supply feeRule explicitly or configure rates`;
}

function resolveFeeRule(
  services: McpServices,
  input: EconomicsInput,
): FeeRule | { error: string; requiresConfiguration: boolean } {
  if (input.feeRule !== undefined) {
    return input.feeRule;
  }
  if (input.platform === undefined || input.market === undefined) {
    return {
      error:
        'fee_rule_requires_configuration: platform and market are required when feeRule is omitted',
      requiresConfiguration: true,
    };
  }
  try {
    return services.profitEngine.resolveFeeRule(
      input.platform,
      input.market,
      input.at ?? nowIso(services),
    );
  } catch (error) {
    if (isFeeRuleNotFound(error)) {
      return {
        error: missingFeeRuleMessage(input.platform, input.market),
        requiresConfiguration: true,
      };
    }
    return {
      error: 'fee rule could not be resolved; configure fee rates explicitly',
      requiresConfiguration: true,
    };
  }
}

function feeRuleWarnings(feeRule: FeeRule, requiresConfiguration: boolean): string[] {
  const warnings: string[] = [];
  if (feeRuleConfidence(feeRule) === 'default-estimate') {
    warnings.push(
      `fee rule for ${feeRule.platform}/${feeRule.market} is a default estimate, not independently verified; verify official rates before decisions`,
    );
  }
  if (requiresConfiguration || feeRuleRequiresConfiguration(feeRule)) {
    warnings.push(
      `fee rule for ${feeRule.platform}/${feeRule.market} requires configuration; replace placeholder rates with official rates before decisions`,
    );
  }
  return warnings;
}

function simulationFeeRuleMissingMessage(
  input: EconomicsInput & {
    markets?: readonly string[] | undefined;
    platforms?: readonly string[] | undefined;
  },
): string {
  const basePlatform = input.platform ?? input.feeRule?.platform;
  const baseMarket = input.market ?? input.feeRule?.market;
  const targets = [
    ...(input.markets ?? []).map((market) =>
      basePlatform === undefined ? market : `${basePlatform}/${market}`,
    ),
    ...(input.platforms ?? []).map((platform) =>
      baseMarket === undefined ? platform : `${platform}/${baseMarket}`,
    ),
  ];
  const targetLabel =
    targets.length === 0 ? 'the requested simulation scenarios' : targets.join(', ');
  return `fee_rule_requires_configuration: no built-in fee rule for ${targetLabel}; supply feeRule explicitly or configure rates`;
}

function unsupportedFeeRule(error: string) {
  return {
    status: 'unsupported' as const,
    warnings: [error],
    evidenceIds: [] as string[],
    requiresConfiguration: true,
  };
}

const CALLER_COST_WARNING =
  'cost inputs were supplied by the caller and are not bound to supplier quote evidence';

function toCalculationInput(input: CalculationInputLike, feeRule: FeeRule) {
  const profile = input.costs;
  return {
    sellingPrice: input.sellingPrice,
    quantity: input.quantity,
    feeRule,
    costs: {
      purchaseCost: profile.purchaseCost,
      productionCost: profile.productionCost,
      packagingCost: profile.packagingCost,
      inboundShipping: profile.inboundShipping,
      outboundShipping: profile.outboundShipping,
      platformFees: profile.platformFees,
      paymentFees: profile.paymentFees,
      advertisingCost: profile.advertisingCost,
      refundAllowance: profile.refundAllowance,
      taxCost: profile.taxCost,
      otherCosts: profile.otherCosts,
      currency: profile.currency,
      ...(profile.productId === undefined ? {} : { productId: profile.productId }),
    },
  };
}

function toFeeRuleSummary(rule: FeeRule) {
  return {
    platform: rule.platform,
    market: rule.market,
    effectiveFrom: rule.effectiveFrom,
    ...(rule.effectiveTo === undefined ? {} : { effectiveTo: rule.effectiveTo }),
    ...(rule.transactionFeeRate === undefined
      ? {}
      : { transactionFeeRate: rule.transactionFeeRate }),
    ...(rule.paymentFeeRate === undefined ? {} : { paymentFeeRate: rule.paymentFeeRate }),
    ...(rule.fixedPaymentFee === undefined ? {} : { fixedPaymentFee: rule.fixedPaymentFee }),
    ...(rule.listingFee === undefined ? {} : { listingFee: rule.listingFee }),
    ...(rule.referralFeeRate === undefined ? {} : { referralFeeRate: rule.referralFeeRate }),
    ...(rule.advertisingFeeModel === undefined
      ? {}
      : { advertisingFeeModel: rule.advertisingFeeModel }),
    ...(rule.sourceUrl === undefined ? {} : { sourceUrl: rule.sourceUrl }),
    ...(rule.verifiedAt === undefined ? {} : { verifiedAt: rule.verifiedAt }),
  };
}

export function profitTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'calculate_unit_economics',
      description:
        'Calculate deterministic per-unit revenue, costs, margins and break-even price using a supplied or resolved platform fee rule.',
      mutates: false,
      input: economicsInputSchema,
      output: resultSchema({
        result: profitResultSchema.optional(),
        feeRule: feeRuleSummarySchema.optional(),
        requiresConfiguration: z.boolean().optional(),
      }),
      handler: async (input) => {
        const feeRule = resolveFeeRule(services, input);
        if ('error' in feeRule) {
          return unsupportedFeeRule(feeRule.error);
        }
        const calculation = services.profitEngine.calculateProfit(
          toCalculationInput(input, feeRule),
          { allowPlaceholderFeeRules: true },
        );
        const output = {
          status: 'ok' as const,
          warnings: uniqueStrings([
            ...calculation.warnings.map((warning) => warning.message),
            ...feeRuleWarnings(feeRule, calculation.requiresConfiguration),
            CALLER_COST_WARNING,
          ]),
          evidenceIds: [],
          result: {
            revenue: calculation.revenue,
            totalVariableCost: calculation.totalVariableCost,
            grossProfit: calculation.grossProfit,
            netProfit: calculation.netProfit,
            grossMargin: calculation.grossMargin,
            netMargin: calculation.netMargin,
            breakEvenPrice: calculation.breakEvenPrice,
          },
          feeRule: toFeeRuleSummary(feeRule),
          requiresConfiguration: calculation.requiresConfiguration,
        };
        await recordArtifact(
          services,
          input.researchId,
          'calculate_unit_economics',
          'profit',
          {
            sellingPrice: input.sellingPrice,
            ...(input.platform === undefined ? {} : { platform: input.platform }),
            ...(input.market === undefined ? {} : { market: input.market }),
            ...(input.costs.productId === undefined ? {} : { productId: input.costs.productId }),
          },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'calculate_platform_fees',
      description:
        'Resolve the effective platform fee rule for a platform, market and date. Rates are returned exactly as configured; placeholder rules are not hidden.',
      mutates: false,
      input: z.object({
        platform: z.string().min(1),
        market: z.string().min(1),
        at: z.string().min(1).optional(),
        researchId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        feeRule: feeRuleSummarySchema.optional(),
        requiresConfiguration: z.boolean().optional(),
      }),
      handler: async (input) => {
        try {
          const rule = services.profitEngine.resolveFeeRule(
            input.platform,
            input.market,
            input.at ?? nowIso(services),
          );
          const requiresConfiguration = feeRuleRequiresConfiguration(rule);
          const output = {
            status: 'ok' as const,
            warnings: feeRuleWarnings(rule, requiresConfiguration),
            evidenceIds: [],
            feeRule: toFeeRuleSummary(rule),
            requiresConfiguration,
          };
          await recordArtifact(
            services,
            input.researchId,
            'calculate_platform_fees',
            'profit',
            {
              platform: input.platform,
              market: input.market,
              ...(input.at === undefined ? {} : { at: input.at }),
            },
            output,
          );
          return output;
        } catch (error) {
          if (isFeeRuleNotFound(error)) {
            return unsupportedFeeRule(missingFeeRuleMessage(input.platform, input.market));
          }
          return notFound(
            `fee rule could not be resolved: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      },
    }),

    defineTool({
      name: 'simulate_pricing',
      description:
        'Run one-dimensional pricing/cost sensitivity scenarios using the deterministic profit simulator. Every scenario is calculated by the same profit engine.',
      mutates: false,
      input: economicsObjectSchema
        .extend({
          sellingPrices: z.array(z.number().nonnegative()).max(50).optional(),
          purchaseCosts: z.array(z.number().nonnegative()).max(50).optional(),
          advertisingCosts: z.array(z.number().nonnegative()).max(50).optional(),
          refundRates: z.array(z.number().min(0).max(1)).max(50).optional(),
          markets: z.array(z.string().min(1)).max(20).optional(),
          platforms: z.array(z.string().min(1)).max(20).optional(),
          temuProfile: z.enum(['fully-managed', 'semi-managed', 'local-seller']).optional(),
        })
        .refine(
          (input) =>
            input.feeRule !== undefined ||
            (input.platform !== undefined && input.market !== undefined),
          { message: 'provide feeRule or both platform and market' },
        ),
      output: resultSchema({
        simulation: analysisSchema.optional(),
        requiresConfiguration: z.boolean().optional(),
      }),
      handler: async (input) => {
        const feeRule = resolveFeeRule(services, input);
        if ('error' in feeRule) {
          return unsupportedFeeRule(feeRule.error);
        }
        try {
          const simulation = services.profitEngine.simulateProfit({
            base: toCalculationInput(input, feeRule),
            ...(input.sellingPrices === undefined ? {} : { sellingPrices: input.sellingPrices }),
            ...(input.purchaseCosts === undefined ? {} : { purchaseCosts: input.purchaseCosts }),
            ...(input.advertisingCosts === undefined
              ? {}
              : { advertisingCosts: input.advertisingCosts }),
            ...(input.refundRates === undefined ? {} : { refundRates: input.refundRates }),
            ...(input.markets === undefined ? {} : { markets: input.markets }),
            ...(input.platforms === undefined ? {} : { platforms: input.platforms }),
            ...(input.at === undefined ? {} : { at: input.at }),
            ...(input.temuProfile === undefined ? {} : { temuProfile: input.temuProfile }),
          });
          const output = {
            status: 'ok' as const,
            warnings: uniqueStrings([
              ...simulation.scenarios.flatMap((scenario) =>
                scenario.result.warnings.map((warning) => warning.message),
              ),
              ...feeRuleWarnings(feeRule, simulation.requiresConfiguration),
              CALLER_COST_WARNING,
            ]),
            evidenceIds: [],
            simulation: simulation as unknown as Record<string, unknown>,
            requiresConfiguration: simulation.requiresConfiguration,
          };
          await recordArtifact(
            services,
            input.researchId,
            'simulate_pricing',
            'profit',
            {
              ...(input.platform === undefined ? {} : { platform: input.platform }),
              ...(input.market === undefined ? {} : { market: input.market }),
              ...(input.markets === undefined ? {} : { markets: input.markets }),
              ...(input.platforms === undefined ? {} : { platforms: input.platforms }),
            },
            output,
          );
          return output;
        } catch (error) {
          if (isFeeRuleNotFound(error)) {
            return unsupportedFeeRule(simulationFeeRuleMissingMessage(input));
          }
          if (isTemuProfileRequiredError(error)) {
            return unsupportedFeeRule(
              'temu_profile_required: supply an explicit temuProfile (fully-managed, semi-managed or local-seller) for Temu platform scenarios',
            );
          }
          return notFound(
            `pricing simulation failed: ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      },
    }),

    defineTool({
      name: 'compare_market_profitability',
      description:
        'Compare net profit for one product across markets using each market’s effective fee rule.',
      mutates: false,
      input: z.object({
        platform: z.string().min(1),
        markets: z.array(z.string().min(1)).min(1).max(20),
        at: z.string().min(1).optional(),
        researchId: z.string().min(1).optional(),
        base: economicsObjectSchema.omit({
          feeRule: true,
          platform: true,
          market: true,
          at: true,
          researchId: true,
        }),
      }),
      output: resultSchema({
        comparisons: z.array(
          z.object({
            market: z.string().min(1),
            feeRule: feeRuleSummarySchema,
            revenue: z.number(),
            netProfit: z.number(),
            netMargin: z.number(),
            breakEvenPrice: z.number(),
            requiresConfiguration: z.boolean(),
            warnings: z.array(z.string()),
          }),
        ),
      }),
      handler: async (input) => {
        const warnings: string[] = [];
        const comparisons: Array<{
          market: string;
          feeRule: ReturnType<typeof toFeeRuleSummary>;
          revenue: number;
          netProfit: number;
          netMargin: number;
          breakEvenPrice: number;
          requiresConfiguration: boolean;
          warnings: string[];
        }> = [];
        for (const market of input.markets) {
          let feeRule: FeeRule;
          try {
            feeRule = services.profitEngine.resolveFeeRule(
              input.platform,
              market,
              input.at ?? nowIso(services),
            );
          } catch (error) {
            warnings.push(
              `${market}: ${
                isFeeRuleNotFound(error)
                  ? missingFeeRuleMessage(input.platform, market)
                  : 'fee rule could not be resolved'
              }`,
            );
            continue;
          }
          const calculation = services.profitEngine.calculateProfit(
            toCalculationInput({ ...input.base, quantity: input.base.quantity }, feeRule),
            { allowPlaceholderFeeRules: true },
          );
          const marketWarnings = uniqueStrings([
            ...calculation.warnings.map((warning) => warning.message),
            ...feeRuleWarnings(feeRule, calculation.requiresConfiguration),
          ]);
          warnings.push(...marketWarnings);
          comparisons.push({
            market,
            feeRule: toFeeRuleSummary(feeRule),
            revenue: calculation.revenue,
            netProfit: calculation.netProfit,
            netMargin: calculation.netMargin,
            breakEvenPrice: calculation.breakEvenPrice,
            requiresConfiguration: calculation.requiresConfiguration,
            warnings: marketWarnings,
          });
        }
        comparisons.sort((left, right) => right.netProfit - left.netProfit);
        const output = {
          status: comparisons.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings: uniqueStrings(warnings),
          evidenceIds: [],
          comparisons,
        };
        await recordArtifact(
          services,
          input.researchId,
          'compare_market_profitability',
          'profit',
          {
            platform: input.platform,
            markets: input.markets,
            ...(input.at === undefined ? {} : { at: input.at }),
          },
          output,
        );
        return output;
      },
    }),
  ];
}
