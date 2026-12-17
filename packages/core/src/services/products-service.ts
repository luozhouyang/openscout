import type {
  Evidence,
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
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import type { DatabaseClient } from '@openscout/database';
import {
  CollectionChunkRepository,
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  MatchRepository,
  NicheRepository,
  ObservationRepository,
  OpportunityRepository,
  OpportunityScoringRepository,
  ProductLinkRepository,
  ProductRepository,
  ProfitRepository,
  ReviewAspectRepository,
  ReviewRepository,
  SellerRepository,
  SocialCommentRepository,
  SocialPostListingRepository,
  SocialPostRepository,
} from '@openscout/database';
import {
  analyzeCompetition,
  analyzeCustomerSegmentsDetailed,
  extractCommentThemes,
  extractReviewThemes,
  validateMarket,
} from '@openscout/intelligence';

import { EntryStrategyService } from './entry-strategy-service.ts';
import { KeywordBackfillService } from './keyword-backfill-service.ts';
import { KeywordTrendService } from './keyword-trend-service.ts';
import { OpportunityScoringService } from './opportunity-scoring-service.ts';
import { ProductAnalysisService } from './product-analysis-service.ts';
import { ProductService } from './product-service.ts';
import { SqliteResearchTaskStore } from './research-task-store.ts';
import { ReviewAnalysisService } from './review-analysis-service.ts';
import { resolveMarket } from './market-service.ts';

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

export interface ProductsServiceHandlers {
  list: (input: ProductListInput) => Promise<ProductListResult>;
  listKeywordFacets: () => Promise<ProductKeywordFacet[]>;
  get: (input: { id: string }) => Promise<ProductDetail>;
  update: (input: ProductUpdateInput) => Promise<ProductRecord>;
  merge: (input: { targetId: string; sourceIds: readonly string[] }) => Promise<ProductRecord>;
  split: (input: { productId: string; listingId: string }) => Promise<ProductRecord>;
  archive: (input: { id: string }) => Promise<ProductRecord>;
  delete: (input: { id: string }) => Promise<{ deleted: boolean }>;
  listMatches: (input: {
    limit?: number | undefined;
    offset?: number | undefined;
  }) => Promise<ProductMatchListResult>;
  resolveMatch: (input: ProductResolveMatchInput) => Promise<{ merged: boolean }>;
  promoteOpportunity: (input: { opportunityId: string }) => Promise<ProductRecord>;
  updateKeywords: (input: ProductUpdateKeywordsInput) => Promise<ProductKeywordLink[]>;
  updateCompetitors: (input: ProductUpdateCompetitorsInput) => Promise<ProductCompetitorLink[]>;
  updateOpportunities: (
    input: ProductUpdateOpportunitiesInput,
  ) => Promise<ProductOpportunityLink[]>;
  suggestKeywords: (input: { productId: string }) => Promise<ProductSuggestion[]>;
  suggestCompetitors: (input: {
    productId: string;
    marketId: string;
  }) => Promise<ProductSuggestion[]>;
  getEvidence: (input: { productId: string; limit?: number | undefined }) => Promise<Evidence[]>;
  getEntryStrategy: (input: {
    productId: string;
    marketId: string;
  }) => Promise<ProductEntryStrategy>;
  getDemandAnalysis: (input: {
    productId: string;
    marketId: string;
    period: { start: string; end: string };
  }) => Promise<ProductDemandAnalysis>;
  getCompetitionAnalysis: (input: {
    productId: string;
    marketId: string;
  }) => Promise<ProductCompetitionAnalysis>;
  getCustomerAnalysis: (input: {
    productId: string;
    marketId: string;
  }) => Promise<ProductCustomerAnalysis>;
  getReviewSummary: (input: {
    productId: string;
    listingId?: string | undefined;
  }) => Promise<ProductReviewSummary>;
  getReviews: (input: {
    productId: string;
    limit?: number | undefined;
    offset?: number | undefined;
  }) => Promise<ProductReviewListResult>;
  backfillKeywords: (input: {
    dryRun?: boolean | undefined;
  }) => Promise<ProductBackfillKeywordsResult>;
}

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

function buildProductsService(deps: {
  products: ProductsServicePort;
  /** Optional so callers without the scoring service fail closed, not silently. */
  scoring?: ProductsScoringSource | undefined;
  /** Optional so callers without the analysis service fail closed, not silently. */
  analysis?: ProductsAnalysisPort | undefined;
  /** Optional keyword backfill port, kept separate from ProductsServicePort. */
  backfillKeywords?:
    | ((input: { dryRun?: boolean | undefined }) => ProductBackfillKeywordsResult)
    | undefined;
}): ProductsServiceHandlers {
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
    list: async (input) => deps.products.list(input),
    listKeywordFacets: async () => deps.products.listKeywordFacets(),
    get: async (input) => requireDetail(input.id),
    update: async (input) => {
      const { id, ...patch } = input;
      return deps.products.update(id, patch);
    },
    merge: async (input) => deps.products.merge(input.targetId, input.sourceIds),
    split: async (input) => deps.products.split(input.productId, input.listingId),
    archive: async (input) => deps.products.archive(input.id),
    delete: async (input) => {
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
    listMatches: async (input) => deps.products.listMatches(input),
    resolveMatch: async (input) => deps.products.resolveMatch(input),
    promoteOpportunity: async (input) => deps.products.promoteOpportunity(input.opportunityId),
    updateKeywords: async (input) => deps.products.updateKeywords(input),
    updateCompetitors: async (input) => deps.products.updateCompetitors(input),
    updateOpportunities: async (input) => deps.products.updateOpportunities(input),
    suggestKeywords: async (input) => deps.products.suggestKeywords(input.productId),
    suggestCompetitors: async (input) =>
      deps.products.suggestCompetitors(input.productId, input.marketId),
    getEvidence: async (input) =>
      input.limit === undefined
        ? deps.products.getEvidence(input.productId)
        : deps.products.getEvidence(input.productId, input.limit),
    getDemandAnalysis: async (input) =>
      requireAnalysis().getDemandAnalysis({
        productId: input.productId,
        market: resolveMarket(input.marketId),
        period: { start: input.period.start, end: input.period.end },
      }),
    getCompetitionAnalysis: async (input) =>
      requireAnalysis().getCompetitionAnalysis({
        productId: input.productId,
        market: resolveMarket(input.marketId),
      }),
    getCustomerAnalysis: async (input) =>
      requireAnalysis().getCustomerAnalysis({
        productId: input.productId,
        market: resolveMarket(input.marketId),
      }),
    getEntryStrategy: async (input) =>
      requireAnalysis().getEntryStrategy({
        productId: input.productId,
        market: resolveMarket(input.marketId),
      }),
    getReviewSummary: async (input) =>
      input.listingId === undefined
        ? requireAnalysis().getReviewSummary(input.productId)
        : requireAnalysis().getReviewSummary(input.productId, { listingId: input.listingId }),
    getReviews: async (input) =>
      requireAnalysis().listReviews(input.productId, {
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        ...(input.offset === undefined ? {} : { offset: input.offset }),
      }),
    backfillKeywords: async (input) => {
      if (deps.backfillKeywords === undefined) {
        throw new AppError('NOT_IMPLEMENTED', 'Keyword backfill is not wired');
      }
      return deps.backfillKeywords({ ...input });
    },
  };
}

export class ProductsService {
  readonly list: ProductsServiceHandlers['list'];
  readonly listKeywordFacets: ProductsServiceHandlers['listKeywordFacets'];
  readonly get: ProductsServiceHandlers['get'];
  readonly update: ProductsServiceHandlers['update'];
  readonly merge: ProductsServiceHandlers['merge'];
  readonly split: ProductsServiceHandlers['split'];
  readonly archive: ProductsServiceHandlers['archive'];
  readonly delete: ProductsServiceHandlers['delete'];
  readonly listMatches: ProductsServiceHandlers['listMatches'];
  readonly resolveMatch: ProductsServiceHandlers['resolveMatch'];
  readonly promoteOpportunity: ProductsServiceHandlers['promoteOpportunity'];
  readonly updateKeywords: ProductsServiceHandlers['updateKeywords'];
  readonly updateCompetitors: ProductsServiceHandlers['updateCompetitors'];
  readonly updateOpportunities: ProductsServiceHandlers['updateOpportunities'];
  readonly suggestKeywords: ProductsServiceHandlers['suggestKeywords'];
  readonly suggestCompetitors: ProductsServiceHandlers['suggestCompetitors'];
  readonly getEvidence: ProductsServiceHandlers['getEvidence'];
  readonly getEntryStrategy: ProductsServiceHandlers['getEntryStrategy'];
  readonly getDemandAnalysis: ProductsServiceHandlers['getDemandAnalysis'];
  readonly getCompetitionAnalysis: ProductsServiceHandlers['getCompetitionAnalysis'];
  readonly getCustomerAnalysis: ProductsServiceHandlers['getCustomerAnalysis'];
  readonly getReviewSummary: ProductsServiceHandlers['getReviewSummary'];
  readonly getReviews: ProductsServiceHandlers['getReviews'];
  readonly backfillKeywords: ProductsServiceHandlers['backfillKeywords'];
  constructor(deps: Parameters<typeof buildProductsService>[0]) {
    const impl = buildProductsService(deps);
    this.list = impl.list;
    this.listKeywordFacets = impl.listKeywordFacets;
    this.get = impl.get;
    this.update = impl.update;
    this.merge = impl.merge;
    this.split = impl.split;
    this.archive = impl.archive;
    this.delete = impl.delete;
    this.listMatches = impl.listMatches;
    this.resolveMatch = impl.resolveMatch;
    this.promoteOpportunity = impl.promoteOpportunity;
    this.updateKeywords = impl.updateKeywords;
    this.updateCompetitors = impl.updateCompetitors;
    this.updateOpportunities = impl.updateOpportunities;
    this.suggestKeywords = impl.suggestKeywords;
    this.suggestCompetitors = impl.suggestCompetitors;
    this.getEvidence = impl.getEvidence;
    this.getEntryStrategy = impl.getEntryStrategy;
    this.getDemandAnalysis = impl.getDemandAnalysis;
    this.getCompetitionAnalysis = impl.getCompetitionAnalysis;
    this.getCustomerAnalysis = impl.getCustomerAnalysis;
    this.getReviewSummary = impl.getReviewSummary;
    this.getReviews = impl.getReviews;
    this.backfillKeywords = impl.backfillKeywords;
  }
  static fromDatabase(db: DatabaseClient): ProductsService {
    const products = new ProductRepository(db);
    const links = new ProductLinkRepository(db);
    const listings = new ListingRepository(db);
    const reviews = new ReviewRepository(db);
    const reviewAspects = new ReviewAspectRepository(db);
    const keywords = new KeywordRepository(db);
    const niches = new NicheRepository(db);
    const opportunities = new OpportunityRepository(db);
    const observations = new ObservationRepository(db);
    const assessments = new OpportunityScoringRepository(db);
    const productService = new ProductService({
      db,
      products,
      links,
      listings,
      matches: new MatchRepository(db),
      profits: new ProfitRepository(db),
      evidence: new EvidenceRepository(db),
      opportunities,
      keywords,
      niches,
      observations,
      reviews,
      sellers: new SellerRepository(db),
    });
    const scoring = new OpportunityScoringService({ assessments, opportunities, links });
    const keywordTrends = new KeywordTrendService({ keywords });
    const reviewAnalysis = new ReviewAnalysisService({ reviews, aspects: reviewAspects });
    const productAnalysis = new ProductAnalysisService({
      products,
      links,
      listings,
      reviews,
      reviewAspects,
      reviewAnalysis,
      keywords,
      observations,
      socialPostListings: new SocialPostListingRepository(db),
      socialPosts: new SocialPostRepository(db),
      socialComments: new SocialCommentRepository(db),
      opportunities,
      niches,
      scoring,
      trends: keywordTrends,
      intelligence: {
        validateMarket,
        analyzeCompetition,
        extractReviewThemes,
        extractCommentThemes,
        analyzeCustomerSegmentsDetailed,
      },
    });
    const entryStrategy = new EntryStrategyService({
      products: productService,
      analysis: productAnalysis,
      profits: new ProfitRepository(db),
    });
    const keywordBackfill = new KeywordBackfillService({
      research: new SqliteResearchTaskStore(db),
      chunks: new CollectionChunkRepository(db),
      products: productService,
    });
    return new ProductsService({
      products: productService,
      scoring,
      analysis: {
        getDemandAnalysis: (input) => productAnalysis.getDemandAnalysis(input),
        getCompetitionAnalysis: (input) => productAnalysis.getCompetitionAnalysis(input),
        getCustomerAnalysis: (input) => productAnalysis.getCustomerAnalysis(input),
        getReviewSummary: (productId, reviewOptions) =>
          productAnalysis.getReviewSummary(productId, reviewOptions),
        listReviews: (productId, reviewOptions) =>
          productAnalysis.listReviews(productId, reviewOptions),
        getEntryStrategy: (input) => entryStrategy.getEntryStrategy(input),
      },
      backfillKeywords: (input) => keywordBackfill.backfill(input),
    });
  }
}
