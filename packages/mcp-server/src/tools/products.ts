import {
  type Market,
  ProductCompetitionAnalysisSchema,
  ProductCustomerAnalysisSchema,
  ProductDecisionSchema,
  ProductDemandAnalysisSchema,
  ProductDetailSchema,
  ProductRecordSchema,
  ProductStatusSchema,
  ProductSummarySchema,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import { clampLimit, resultSchema } from './helpers.ts';

/**
 * Product-workspace tools over the persisted products and their analysis tabs.
 *
 * The tools are thin projections of `ProductMcpPort`: no product, listing or
 * metric is derived here. An unwired port answers `unsupported` with a warning,
 * a missing row answers `not_found`, and an analysis failure answers
 * `insufficient_data` with the service's message instead of throwing at the
 * model. Optional measurements stay absent; nothing is defaulted to zero.
 */

/** Detail fields minus the base result fields so they can be hoisted. */
const productDetailFields = ProductDetailSchema.omit({
  evidenceIds: true,
  warnings: true,
});

const analysisSectionSchema = z.enum(['demand', 'competition', 'customer']);

/**
 * Analysis statuses mirror the contract's `ok | partial | insufficient_data`
 * plus the tool-level `unsupported | not_found`, because this tool reports the
 * analysis outcome directly instead of wrapping it in another status.
 */
const productAnalysisResultSchema = z.object({
  status: z.enum(['ok', 'partial', 'insufficient_data', 'unsupported', 'not_found']),
  warnings: z.array(z.string()),
  evidenceIds: z.array(z.string().min(1)),
  section: analysisSectionSchema,
  marketId: z.string().min(1),
  analysis: z
    .union([
      ProductDemandAnalysisSchema,
      ProductCompetitionAnalysisSchema,
      ProductCustomerAnalysisSchema,
    ])
    .optional(),
});

const NOT_WIRED = 'product workspace service is not available in this deployment';

/** The documented default analysis window: the last 90 days. */
function defaultPeriod(services: McpServices): { start: string; end: string } {
  const end = (services.now ?? (() => new Date()))();
  const start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/** Safe message for a failed analysis call; unknown errors stay generic. */
function failureWarning(error: unknown): string {
  return error instanceof AppError ? error.message : 'product analysis failed';
}

function productMissing(error: unknown): boolean {
  return error instanceof AppError && error.message.includes('PRODUCT_NOT_FOUND');
}

function opportunityMissing(error: unknown): boolean {
  return error instanceof AppError && error.message.includes('PRODUCT_OPPORTUNITY_NOT_FOUND');
}

export function productTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'list_products',
      description:
        'List persisted products with their decisions, platforms, price ranges and measured signal fields. Metrics that were never measured stay absent.',
      mutates: false,
      input: z.object({
        status: ProductStatusSchema.optional(),
        decision: ProductDecisionSchema.optional(),
        query: z.string().trim().min(1).max(200).optional(),
        limit: z.number().int().positive().max(100).optional(),
      }),
      output: resultSchema({
        items: z.array(ProductSummarySchema).optional(),
        total: z.number().int().nonnegative().optional(),
      }),
      handler: (input) => {
        const products = services.products;
        if (products === undefined) {
          return { status: 'unsupported' as const, warnings: [NOT_WIRED], evidenceIds: [] };
        }
        const result = products.list({
          limit: clampLimit(input.limit, 50, 100),
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.status === undefined ? {} : { status: input.status }),
          ...(input.decision === undefined ? {} : { decision: input.decision }),
        });
        return {
          status: result.items.length > 0 ? ('ok' as const) : ('not_found' as const),
          warnings: result.total === 0 ? ['no persisted products matched the filters'] : [],
          evidenceIds: [],
          items: result.items,
          total: result.total,
        };
      },
    }),

    defineTool({
      name: 'get_product',
      description:
        'Load one persisted product with its listings, keyword/competitor/opportunity links, pending matches, summary and evidence ids.',
      mutates: false,
      input: z.object({ id: z.string().min(1) }),
      output: resultSchema({ detail: productDetailFields.optional() }),
      handler: (input) => {
        const products = services.products;
        if (products === undefined) {
          return { status: 'unsupported' as const, warnings: [NOT_WIRED], evidenceIds: [] };
        }
        const detail = products.get(input.id);
        if (detail === undefined) {
          return {
            status: 'not_found' as const,
            warnings: [`product not found: ${input.id}`],
            evidenceIds: [],
          };
        }
        return {
          status: 'ok' as const,
          warnings: detail.warnings,
          evidenceIds: detail.evidenceIds,
          detail,
        };
      },
    }),

    defineTool({
      name: 'get_product_analysis',
      description:
        'Read one product analysis tab for a market: demand (keyword and listing metrics), competition (confirmed competitors only) or customer (own review themes). Missing inputs return insufficient_data with warnings instead of throwing.',
      mutates: false,
      input: z.object({
        productId: z.string().min(1),
        marketId: z.string().min(1),
        period: z.object({ start: z.string().min(1), end: z.string().min(1) }).optional(),
        section: analysisSectionSchema,
      }),
      output: productAnalysisResultSchema,
      handler: async (input) => {
        const products = services.products;
        if (products === undefined) {
          return {
            status: 'unsupported' as const,
            warnings: [NOT_WIRED],
            evidenceIds: [],
            section: input.section,
            marketId: input.marketId,
          };
        }

        let market: Market;
        try {
          market = products.resolveMarket(input.marketId);
        } catch (error) {
          return {
            status: 'unsupported' as const,
            warnings: [failureWarning(error)],
            evidenceIds: [],
            section: input.section,
            marketId: input.marketId,
          };
        }

        try {
          if (input.section === 'demand') {
            const analysis = await products.getDemandAnalysis({
              productId: input.productId,
              market,
              period: input.period ?? defaultPeriod(services),
            });
            return {
              status: analysis.status,
              warnings: analysis.warnings,
              evidenceIds: analysis.evidenceIds,
              section: input.section,
              marketId: market.id,
              analysis,
            };
          }
          if (input.section === 'competition') {
            const analysis = await products.getCompetitionAnalysis({
              productId: input.productId,
              market,
            });
            return {
              status: analysis.status,
              warnings: analysis.warnings,
              evidenceIds: analysis.evidenceIds,
              section: input.section,
              marketId: market.id,
              analysis,
            };
          }
          const analysis = await products.getCustomerAnalysis({
            productId: input.productId,
            market,
          });
          return {
            status: analysis.status,
            warnings: analysis.warnings,
            evidenceIds: analysis.evidenceIds,
            section: input.section,
            marketId: market.id,
            analysis,
          };
        } catch (error) {
          return {
            status: productMissing(error) ? ('not_found' as const) : ('insufficient_data' as const),
            warnings: [failureWarning(error)],
            evidenceIds: [],
            section: input.section,
            marketId: market.id,
          };
        }
      },
    }),

    defineTool({
      name: 'merge_products',
      description:
        'Merge one or more source products into a target product. The merge moves listings, links and profit rows in one transaction and archives the sources.',
      mutates: true,
      input: z.object({
        targetId: z.string().min(1),
        sourceIds: z.array(z.string().min(1)).min(1),
      }),
      output: resultSchema({ product: ProductRecordSchema.optional() }),
      handler: (input) => {
        const products = services.products;
        if (products === undefined) {
          return { status: 'unsupported' as const, warnings: [NOT_WIRED], evidenceIds: [] };
        }
        try {
          const product = products.merge(input.targetId, input.sourceIds);
          return { status: 'ok' as const, warnings: [], evidenceIds: [], product };
        } catch (error) {
          if (productMissing(error)) {
            return {
              status: 'not_found' as const,
              warnings: [failureWarning(error)],
              evidenceIds: [],
            };
          }
          throw error;
        }
      },
    }),

    defineTool({
      name: 'promote_opportunity_to_product',
      description:
        'Promote an opportunity into a confirmed product. A repeat promotion reuses the live product instead of creating another one.',
      mutates: true,
      input: z.object({ opportunityId: z.string().min(1) }),
      output: resultSchema({ product: ProductRecordSchema.optional() }),
      handler: (input) => {
        const products = services.products;
        if (products === undefined) {
          return { status: 'unsupported' as const, warnings: [NOT_WIRED], evidenceIds: [] };
        }
        try {
          const product = products.promoteOpportunity(input.opportunityId);
          return { status: 'ok' as const, warnings: [], evidenceIds: [], product };
        } catch (error) {
          if (opportunityMissing(error)) {
            return {
              status: 'not_found' as const,
              warnings: [failureWarning(error)],
              evidenceIds: [],
            };
          }
          throw error;
        }
      },
    }),
  ];
}
