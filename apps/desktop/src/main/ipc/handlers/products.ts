import type {
  Evidence,
  IpcInput,
  IpcOutput,
  Market,
  ProductBackfillKeywordsResult,
  ProductCompetitionAnalysis,
  ProductCompetitorLink,
  ProductCustomerAnalysis,
  ProductDemandAnalysis,
  ProductDetail,
  ProductEntryStrategy,
  ProductKeywordFacet,
  ProductKeywordLink,
  ProductListInput,
  ProductListResult,
  ProductMatchListResult,
  ProductOpportunityLink,
  ProductRecord,
  ProductResolveMatchInput,
  ProductReviewListResult,
  ProductReviewSummary,
  ProductSuggestion,
  ProductUpdateCompetitorsInput,
  ProductUpdateInput,
  ProductUpdateKeywordsInput,
  ProductUpdateOpportunitiesInput,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import { resolveMarket } from './market';

/**
 * `products.*` IPC handlers for the product workspace.
 *
 * Every handler delegates to `ProductService` through the narrow port below
 * and leaves its input untouched: a missing filter stays missing so the
 * service applies its documented defaults instead of the IPC layer inventing
 * one. The router wraps each handler with `fromMap`, which validates the
 * input and output against the contract's `IpcMap` schemas.
 *
 * `get` maps a missing product to the same `PRODUCT_NOT_FOUND` failure the
 * service uses everywhere else, because the contract has no "not found"
 * variant and the detail page keys its empty state off that message.
 */

export const PRODUCT_IPC_CHANNELS = [
  'products.list',
  'products.listKeywordFacets',
  'products.get',
  'products.update',
  'products.merge',
  'products.split',
  'products.archive',
  'products.delete',
  'products.listMatches',
  'products.resolveMatch',
  'products.promoteOpportunity',
  'products.updateKeywords',
  'products.updateCompetitors',
  'products.updateOpportunities',
  'products.suggestKeywords',
  'products.suggestCompetitors',
  'products.getEvidence',
  'products.getEntryStrategy',
  'products.getDemandAnalysis',
  'products.getCompetitionAnalysis',
  'products.getCustomerAnalysis',
  'products.getReviewSummary',
  'products.getReviews',
  'products.backfillKeywords',
] as const;

export type ProductIpcChannel = (typeof PRODUCT_IPC_CHANNELS)[number];

export type ProductsIpcHandlers = {
  [K in ProductIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/** Editable product fields; the id travels separately. */
export type ProductUpdatePatch = Omit<ProductUpdateInput, 'id'>;

/**
 * The `ProductService` surface these handlers need. Signatures mirror the
 * service's public methods: ids travel positionally, list inputs stay one
 * options object, and `get` can miss.
 */
export interface ProductsServicePort {
  list(input: ProductListInput): ProductListResult;
  listKeywordFacets(): ProductKeywordFacet[];
  get(id: string): ProductDetail | undefined;
  update(id: string, patch: ProductUpdatePatch): ProductRecord;
  merge(targetId: string, sourceIds: readonly string[]): ProductRecord;
  split(productId: string, listingId: string): ProductRecord;
  archive(id: string): ProductRecord;
  delete(id: string): boolean;
  listMatches(input: {
    limit?: number | undefined;
    offset?: number | undefined;
  }): ProductMatchListResult;
  resolveMatch(input: ProductResolveMatchInput): { merged: boolean };
  promoteOpportunity(opportunityId: string): ProductRecord;
  updateKeywords(input: ProductUpdateKeywordsInput): ProductKeywordLink[];
  updateCompetitors(input: ProductUpdateCompetitorsInput): ProductCompetitorLink[];
  updateOpportunities(input: ProductUpdateOpportunitiesInput): ProductOpportunityLink[];
  suggestKeywords(productId: string, marketId?: string): ProductSuggestion[];
  suggestCompetitors(productId: string, marketId: string): ProductSuggestion[];
  getEvidence(productId: string, limit?: number): Evidence[];
}

/**
 * The product-analysis surface these handlers need.
 *
 * Analysis is kept separate from `ProductsServicePort` because it lives in
 * `ProductAnalysisService` and needs the resolved `Market` object, not the
 * renderer's market id. The router still validates both directions against
 * the contract.
 */
export interface ProductsAnalysisPort {
  getDemandAnalysis(input: {
    productId: string;
    market: Market;
    period: { start: string; end: string };
  }): Promise<ProductDemandAnalysis>;
  getCompetitionAnalysis(input: {
    productId: string;
    market: Market;
  }): Promise<ProductCompetitionAnalysis>;
  getCustomerAnalysis(input: {
    productId: string;
    market: Market;
  }): Promise<ProductCustomerAnalysis>;
  getEntryStrategy(input: { productId: string; market: Market }): Promise<ProductEntryStrategy>;
  getReviewSummary(
    productId: string,
    options?: { listingId?: string | undefined },
  ): Promise<ProductReviewSummary>;
  listReviews(
    productId: string,
    options?: { limit?: number | undefined; offset?: number | undefined },
  ): Promise<ProductReviewListResult>;
}

/** Opportunity score recomputation after a delete changes linked assessments. */
export interface ProductsScoringSource {
  recompute: (opportunityId: string) => unknown;
}

export function createProductsIpcHandlers(deps: {
  products: ProductsServicePort;
  /** Optional so callers without the scoring service fail closed, not silently. */
  scoring?: ProductsScoringSource | undefined;
  /** Optional so callers without the analysis service fail closed, not silently. */
  analysis?: ProductsAnalysisPort | undefined;
  /** Optional keyword backfill port, kept separate from ProductsServicePort. */
  backfillKeywords?:
    | ((input: { dryRun?: boolean | undefined }) => ProductBackfillKeywordsResult)
    | undefined;
}): ProductsIpcHandlers {
  const requireAnalysis = (): ProductsAnalysisPort => {
    if (deps.analysis === undefined) {
      throw new AppError('NOT_IMPLEMENTED', 'Product analysis service is not wired');
    }
    return deps.analysis;
  };

  const requireDetail = (id: string): ProductDetail => {
    const detail = deps.products.get(id);
    if (detail === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_NOT_FOUND: product ${id} does not exist`, {
        context: { reason: 'not_found', productId: id },
      });
    }
    return detail;
  };

  return {
    'products.list': async (input) => deps.products.list(input),
    'products.listKeywordFacets': async () => deps.products.listKeywordFacets(),
    'products.get': async (input) => requireDetail(input.id),
    'products.update': async (input) => {
      const { id, ...patch } = input;
      return deps.products.update(id, patch);
    },
    'products.merge': async (input) => deps.products.merge(input.targetId, input.sourceIds),
    'products.split': async (input) => deps.products.split(input.productId, input.listingId),
    'products.archive': async (input) => deps.products.archive(input.id),
    'products.delete': async (input) => {
      // Read the links first: deletion removes the rows that name them.
      const detail = deps.products.get(input.id);
      const opportunityIds = [
        ...new Set(detail?.opportunities.map((link) => link.opportunityId) ?? []),
      ];
      const deleted = deps.products.delete(input.id);
      if (deleted && deps.scoring !== undefined) {
        for (const opportunityId of opportunityIds) {
          try {
            deps.scoring.recompute(opportunityId);
          } catch (error) {
            // Scoring is derivative and must never turn a successful delete
            // into a failed request.
            console.warn('[products] failed to recompute opportunity after delete', error);
          }
        }
      }
      return { deleted };
    },
    'products.listMatches': async (input) => deps.products.listMatches(input),
    'products.resolveMatch': async (input) => deps.products.resolveMatch(input),
    'products.promoteOpportunity': async (input) =>
      deps.products.promoteOpportunity(input.opportunityId),
    'products.updateKeywords': async (input) => deps.products.updateKeywords(input),
    'products.updateCompetitors': async (input) => deps.products.updateCompetitors(input),
    'products.updateOpportunities': async (input) => deps.products.updateOpportunities(input),
    'products.suggestKeywords': async (input) => deps.products.suggestKeywords(input.productId),
    'products.suggestCompetitors': async (input) =>
      deps.products.suggestCompetitors(input.productId, input.marketId),
    'products.getEvidence': async (input) =>
      input.limit === undefined
        ? deps.products.getEvidence(input.productId)
        : deps.products.getEvidence(input.productId, input.limit),
    'products.getDemandAnalysis': async (input) =>
      requireAnalysis().getDemandAnalysis({
        productId: input.productId,
        market: resolveMarket(input.marketId),
        period: { start: input.period.start, end: input.period.end },
      }),
    'products.getCompetitionAnalysis': async (input) =>
      requireAnalysis().getCompetitionAnalysis({
        productId: input.productId,
        market: resolveMarket(input.marketId),
      }),
    'products.getCustomerAnalysis': async (input) =>
      requireAnalysis().getCustomerAnalysis({
        productId: input.productId,
        market: resolveMarket(input.marketId),
      }),
    'products.getEntryStrategy': async (input) =>
      requireAnalysis().getEntryStrategy({
        productId: input.productId,
        market: resolveMarket(input.marketId),
      }),
    'products.getReviewSummary': async (input) =>
      input.listingId === undefined
        ? requireAnalysis().getReviewSummary(input.productId)
        : requireAnalysis().getReviewSummary(input.productId, { listingId: input.listingId }),
    'products.getReviews': async (input) =>
      requireAnalysis().listReviews(input.productId, {
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.offset === undefined ? {} : { offset: input.offset }),
      }),
    'products.backfillKeywords': async (input) => {
      if (deps.backfillKeywords === undefined) {
        throw new AppError('NOT_IMPLEMENTED', 'Keyword backfill is not wired');
      }
      return deps.backfillKeywords({ ...input });
    },
  };
}
