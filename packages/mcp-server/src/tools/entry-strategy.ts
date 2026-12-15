import type { ProductEntryStrategy } from '@product-scout/contracts';
import { z } from 'zod';

import type { EntryContentDraft, McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import {
  clampLimit,
  containsText,
  notFound,
  recordArtifact,
  resultSchema,
  unsupported,
  uniqueStrings,
  type ToolBaseResult,
} from './helpers.ts';

const supplierSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  platform: z.string().optional(),
  url: z.string().optional(),
  country: z.string().optional(),
  contact: z.string().optional(),
  minimumOrderQuantity: z.number().optional(),
  leadTimeDays: z.number().optional(),
  verificationStatus: z.string(),
  verifiedAt: z.string().optional(),
});

const quoteSchema = z.object({
  id: z.string().min(1),
  supplierId: z.string().min(1),
  productId: z.string().optional(),
  unitPrice: z.number(),
  currency: z.string(),
  minimumOrderQuantity: z.number(),
  leadTimeDays: z.number().optional(),
  sourceUrl: z.string().optional(),
  verifiedAt: z.string().optional(),
  evidenceId: z.string().optional(),
});

const analysisSchema = z.record(z.string(), z.unknown());

const draftSchema = z.object({
  productConcepts: z.array(z.record(z.string(), z.unknown())),
  differentiationStrategies: z.array(z.string()),
  listingStrategy: z.object({
    descriptionPoints: z.array(z.string()),
    imageGuidance: z.array(z.string()),
  }),
  marketingStrategy: z.object({
    channels: z.array(z.string()),
    messaging: z.array(z.string()),
    launchPlan: z.array(z.string()),
  }),
  assumptions: z.array(z.string()),
  warnings: z.array(z.string()),
  generatedAt: z.string().optional(),
});

const entryTargetSchema = z.object({
  opportunityId: z.string().min(1).optional(),
  productId: z.string().min(1).optional(),
  market: z.string().min(1).optional(),
  researchId: z.string().min(1).optional(),
});

const hasTarget = (input: { opportunityId?: string | undefined; productId?: string | undefined }) =>
  input.opportunityId !== undefined || input.productId !== undefined;
const targetMessage = 'opportunityId or productId is required';

type EntryTargetInput = z.infer<typeof entryTargetSchema>;

function failureMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function resolveEntry(
  services: McpServices,
  input: EntryTargetInput,
): Promise<
  { entry: ProductEntryStrategy; productId: string; marketId: string } | { error: ToolBaseResult }
> {
  if (services.entry === undefined || services.products === undefined) {
    return { error: unsupported(['entry strategy service is not configured']) };
  }
  const productId =
    input.productId ??
    (input.opportunityId === undefined
      ? undefined
      : services.products.findProductIdByOpportunity(input.opportunityId));
  if (productId === undefined) {
    return { error: notFound('opportunity has no promoted product; promote it or pass productId') };
  }
  const opportunityMarket =
    input.opportunityId === undefined
      ? undefined
      : services.opportunities.findById(input.opportunityId)?.targetMarkets[0];
  const marketId = input.market?.trim() || opportunityMarket;
  if (marketId === undefined || marketId.length === 0) {
    return { error: notFound('market is required when the opportunity has no target market') };
  }
  try {
    const entry = await services.entry.getEntryStrategy({
      productId,
      market: services.products.resolveMarket(marketId),
    });
    return { entry, productId, marketId };
  } catch (error) {
    const message = failureMessage(error);
    if (message.includes('PRODUCT_NOT_FOUND')) {
      return { error: notFound(message) };
    }
    if (message.includes('unsupported market')) {
      return { error: unsupported([message]) };
    }
    return {
      error: { status: 'insufficient_data', warnings: [message], evidenceIds: [] },
    };
  }
}

function entryBase(entry: ProductEntryStrategy) {
  return {
    status: entry.status === 'available' ? ('ok' as const) : ('insufficient_data' as const),
    warnings: uniqueStrings([
      ...entry.missing.map((item) => `missing: ${item}`),
      ...entry.warnings,
    ]),
    evidenceIds: entry.evidenceIds,
  };
}

async function attachDraft<T extends ToolBaseResult>(
  services: McpServices,
  resolved: { entry: ProductEntryStrategy; productId: string; marketId: string },
  base: T,
): Promise<T & { draft?: EntryContentDraft }> {
  const { entry, productId, marketId } = resolved;
  if (
    services.entryContent === undefined ||
    entry.status !== 'available' ||
    entry.strategy === undefined
  ) {
    return base;
  }
  const strategy = entry.strategy;
  const productName = services.products?.get?.(productId)?.product.canonicalName ?? productId;
  try {
    const draft = await services.entryContent.generate({
      productName,
      market: marketId,
      allowedEvidenceIds: entry.evidenceIds,
      competitionGaps: strategy.differentiationStrategies,
      customerPainPoints: strategy.listingStrategy.descriptionPoints,
      customerMotivations: [],
      pricing: {
        currency: strategy.pricingStrategy.currency,
        targetPrice: strategy.pricingStrategy.targetPrice,
        minimumPrice: strategy.pricingStrategy.minimumPrice,
        maximumPrice: strategy.pricingStrategy.maximumPrice,
      },
    });
    return { ...base, draft };
  } catch (error) {
    return {
      ...base,
      warnings: uniqueStrings([
        ...base.warnings,
        `model-backed draft was not generated: ${failureMessage(error)}`,
      ]),
    };
  }
}

export function entryStrategyTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'search_suppliers',
      description:
        'Search the persisted supplier catalogue by name, platform, country or URL. Returns verified and unverified suppliers without inventing contact data.',
      mutates: false,
      input: z.object({
        query: z.string().min(1).optional(),
        country: z.string().min(1).optional(),
        platform: z.string().min(1).optional(),
        limit: z.number().int().positive().max(200).optional(),
      }),
      output: resultSchema({
        suppliers: z.array(supplierSchema),
        total: z.number(),
      }),
      handler: (input) => {
        const limit = clampLimit(input.limit, 20, 200);
        const query = input.query?.trim();
        const country = input.country?.trim();
        const platform = input.platform?.trim();
        const matches = services.profits.listSuppliers().filter((supplier) => {
          if (country !== undefined && !containsText(supplier.country, country)) {
            return false;
          }
          if (platform !== undefined && !containsText(supplier.platform, platform)) {
            return false;
          }
          if (query === undefined) {
            return true;
          }
          return (
            containsText(supplier.name, query) ||
            containsText(supplier.platform, query) ||
            containsText(supplier.country, query) ||
            containsText(supplier.url, query)
          );
        });
        const suppliers = matches.slice(0, limit).map((supplier) => ({
          id: supplier.id,
          name: supplier.name,
          verificationStatus: supplier.verificationStatus,
          ...(supplier.platform === undefined ? {} : { platform: supplier.platform }),
          ...(supplier.url === undefined ? {} : { url: supplier.url }),
          ...(supplier.country === undefined ? {} : { country: supplier.country }),
          ...(supplier.contact === undefined ? {} : { contact: supplier.contact }),
          ...(supplier.minimumOrderQuantity === undefined
            ? {}
            : { minimumOrderQuantity: supplier.minimumOrderQuantity }),
          ...(supplier.leadTimeDays === undefined ? {} : { leadTimeDays: supplier.leadTimeDays }),
          ...(supplier.verifiedAt === undefined ? {} : { verifiedAt: supplier.verifiedAt }),
        }));
        return {
          status: suppliers.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings: suppliers.length === 0 ? ['no suppliers matched the filter'] : [],
          evidenceIds: [],
          suppliers,
          total: matches.length,
        };
      },
    }),

    defineTool({
      name: 'compare_supplier_quotes',
      description:
        'Compare persisted supplier quotes. Quotes in different currencies are listed separately rather than converted; evidence ids come from the quote rows.',
      mutates: false,
      input: z.object({
        supplierIds: z.array(z.string().min(1)).min(1).max(50),
        productId: z.string().min(1).optional(),
      }),
      output: resultSchema({
        quotes: z.array(quoteSchema),
        comparisons: z.array(
          z.object({
            supplierId: z.string().min(1),
            supplierName: z.string().optional(),
            quoteId: z.string().min(1),
            unitPrice: z.number(),
            currency: z.string(),
            minimumOrderQuantity: z.number(),
            leadTimeDays: z.number().optional(),
          }),
        ),
      }),
      handler: (input) => {
        const warnings: string[] = [];
        const quotes = input.supplierIds.flatMap((supplierId) => {
          const supplier = services.profits.findSupplier(supplierId);
          if (supplier === undefined) {
            warnings.push(`supplier not found: ${supplierId}`);
            return [];
          }
          return services.profits
            .listQuotes(supplierId)
            .filter(
              (quote) => input.productId === undefined || quote.productId === input.productId,
            );
        });
        if (quotes.length === 0) {
          return notFound('no quotes found for the requested suppliers');
        }
        const currencies = uniqueStrings(quotes.map((quote) => quote.currency));
        if (currencies.length > 1) {
          warnings.push(
            `quotes span multiple currencies (${currencies.join(', ')}); no FX conversion is applied`,
          );
        }
        const comparisons = [...quotes]
          .sort((left, right) => {
            const currencyOrder = left.currency.localeCompare(right.currency);
            return currencyOrder === 0 ? left.unitPrice - right.unitPrice : currencyOrder;
          })
          .map((quote) => {
            const supplier = services.profits.findSupplier(quote.supplierId);
            return {
              supplierId: quote.supplierId,
              ...(supplier?.name === undefined ? {} : { supplierName: supplier.name }),
              quoteId: quote.id,
              unitPrice: quote.unitPrice,
              currency: quote.currency,
              minimumOrderQuantity: quote.minimumOrderQuantity,
              ...(quote.leadTimeDays === undefined ? {} : { leadTimeDays: quote.leadTimeDays }),
            };
          });
        return {
          status: 'ok' as const,
          warnings,
          evidenceIds: uniqueStrings(quotes.map((quote) => quote.evidenceId)),
          quotes: quotes.map((quote) => ({
            id: quote.id,
            supplierId: quote.supplierId,
            unitPrice: quote.unitPrice,
            currency: quote.currency,
            minimumOrderQuantity: quote.minimumOrderQuantity,
            ...(quote.productId === undefined ? {} : { productId: quote.productId }),
            ...(quote.leadTimeDays === undefined ? {} : { leadTimeDays: quote.leadTimeDays }),
            ...(quote.sourceUrl === undefined ? {} : { sourceUrl: quote.sourceUrl }),
            ...(quote.verifiedAt === undefined ? {} : { verifiedAt: quote.verifiedAt }),
            ...(quote.evidenceId === undefined ? {} : { evidenceId: quote.evidenceId }),
          })),
          comparisons,
        };
      },
    }),

    defineTool({
      name: 'generate_product_concepts',
      description:
        'Return evidence-backed product concepts for a product or promoted opportunity. Concepts are only produced from confirmed competition gaps; otherwise the result is insufficient_data with the missing inputs.',
      mutates: false,
      input: entryTargetSchema
        .extend({ count: z.number().int().positive().max(10).optional() })
        .refine(hasTarget, { message: targetMessage }),
      output: resultSchema({
        concepts: z.array(z.record(z.string(), z.unknown())),
        count: z.number(),
        draft: draftSchema.optional(),
      }),
      handler: async (input) => {
        const resolved = await resolveEntry(services, input);
        if ('error' in resolved) {
          return { ...resolved.error, concepts: [], count: 0 };
        }
        const concepts = (resolved.entry.strategy?.productConcepts ?? []).slice(
          0,
          input.count ?? 10,
        );
        const output = await attachDraft(services, resolved, {
          ...entryBase(resolved.entry),
          concepts,
          count: concepts.length,
        });
        await recordArtifact(
          services,
          input.researchId,
          'generate_product_concepts',
          'entry',
          { productId: resolved.productId, market: resolved.marketId },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'recommend_differentiation',
      description:
        'Return differentiation strategies derived from confirmed competition gaps for a product or promoted opportunity. Missing competitor evidence yields insufficient_data.',
      mutates: false,
      input: entryTargetSchema.refine(hasTarget, { message: targetMessage }),
      output: resultSchema({
        strategies: z.array(z.string()),
        count: z.number(),
        draft: draftSchema.optional(),
      }),
      handler: async (input) => {
        const resolved = await resolveEntry(services, input);
        if ('error' in resolved) {
          return { ...resolved.error, strategies: [], count: 0 };
        }
        const strategies = resolved.entry.strategy?.differentiationStrategies ?? [];
        const output = await attachDraft(services, resolved, {
          ...entryBase(resolved.entry),
          strategies,
          count: strategies.length,
        });
        await recordArtifact(
          services,
          input.researchId,
          'recommend_differentiation',
          'entry',
          { productId: resolved.productId, market: resolved.marketId },
          output,
        );
        return output;
      },
    }),

    defineTool({
      name: 'generate_market_entry_plan',
      description:
        'Assemble a market-entry plan from persisted price distribution, supplier quotes and competition gaps. Without price evidence the plan is conditional (insufficient_data) and lists what is missing; no price or supplier is invented.',
      mutates: false,
      input: entryTargetSchema
        .extend({ platform: z.string().min(1).optional() })
        .refine(hasTarget, { message: targetMessage }),
      output: resultSchema({ entry: analysisSchema.optional(), draft: draftSchema.optional() }),
      handler: async (input) => {
        const resolved = await resolveEntry(services, input);
        if ('error' in resolved) {
          return resolved.error;
        }
        const output = await attachDraft(services, resolved, {
          ...entryBase(resolved.entry),
          entry: resolved.entry,
        });
        await recordArtifact(
          services,
          input.researchId,
          'generate_market_entry_plan',
          'entry',
          { productId: resolved.productId, market: resolved.marketId },
          output,
        );
        return output;
      },
    }),
  ];
}
