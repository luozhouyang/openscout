import type {
  Evidence,
  Market,
  MarketEntryStrategy,
  ProductDetail,
  ProfitScenario,
  Supplier,
  SupplierQuote,
} from '@openscout/contracts';
import type { ReportDocument } from '@openscout/report-engine';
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
import { KeywordTrendService } from './keyword-trend-service.ts';
import { OpportunityScoringService } from './opportunity-scoring-service.ts';
import { ProductAnalysisService } from './product-analysis-service.ts';
import { ProductService } from './product-service.ts';
import { ReviewAnalysisService } from './review-analysis-service.ts';

export interface ProductReportEntryStrategy {
  productId: string;
  marketId: string;
  status: 'available' | 'conditional';
  strategy?: MarketEntryStrategy | undefined;
  missing: string[];
  warnings: string[];
  evidenceIds: string[];
}

export interface ProductReportEntryStrategyPort {
  getEntryStrategy(input: {
    productId: string;
    market: Market;
  }): Promise<ProductReportEntryStrategy>;
}

export interface ProductReportServiceDeps {
  products: { get(id: string): ProductDetail | undefined };
  analysis: Pick<
    ProductAnalysisService,
    'getDemandAnalysis' | 'getCompetitionAnalysis' | 'getCustomerAnalysis'
  >;
  entryStrategy: ProductReportEntryStrategyPort;
  profits: {
    listScenarios(limit?: number, offset?: number, productId?: string): ProfitScenario[];
    listQuotesByProduct(productId: string): SupplierQuote[];
    findSupplier(id: string): Supplier | undefined;
  };
  evidence: { findByIds(ids: string[]): Evidence[] };
  now?: (() => Date) | undefined;
}

const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

function uniqueStrings(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed === undefined || trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/**
 * Assembles the six-question report document for one product.
 *
 * Only evidence-backed rows already persisted for the product are projected
 * into the ten canonical sections. Missing analyses keep their section empty
 * (the report engine prints the explicit missing marker) and the gaps are
 * listed in the risk section instead of being filled with invented prose.
 */
export class ProductReportService {
  constructor(private readonly deps: ProductReportServiceDeps) {}

  async buildDocument(input: {
    productId: string;
    market: Market;
  }): Promise<{ title: string; document: ReportDocument; evidenceIds: string[] }> {
    const detail = this.deps.products.get(input.productId);
    if (detail === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_NOT_FOUND: product ${input.productId} does not exist`,
        { context: { reason: 'not_found', productId: input.productId } },
      );
    }

    const now = (this.deps.now ?? (() => new Date()))();
    const period = {
      start: new Date(now.getTime() - ONE_YEAR_MS).toISOString(),
      end: now.toISOString(),
    };
    const [demand, competition, customer, entry] = await Promise.all([
      this.deps.analysis.getDemandAnalysis({
        productId: input.productId,
        market: input.market,
        period,
      }),
      this.deps.analysis.getCompetitionAnalysis({
        productId: input.productId,
        market: input.market,
      }),
      this.deps.analysis.getCustomerAnalysis({
        productId: input.productId,
        market: input.market,
      }),
      this.deps.entryStrategy.getEntryStrategy({
        productId: input.productId,
        market: input.market,
      }),
    ]);

    const scenarios = this.deps.profits.listScenarios(100, 0, input.productId);
    const quotes = this.deps.profits.listQuotesByProduct(input.productId);
    const evidenceIds = uniqueStrings([
      ...detail.evidenceIds,
      ...demand.evidenceIds,
      ...competition.evidenceIds,
      ...customer.evidenceIds,
      ...entry.evidenceIds,
    ]);
    const evidenceRows = this.deps.evidence.findByIds(evidenceIds);

    const warnings = uniqueStrings([
      ...demand.warnings,
      ...competition.warnings,
      ...customer.warnings,
      ...entry.warnings,
      ...entry.missing.map((item) => `进入策略缺口：${item}`),
      ...(scenarios.length === 0 ? ['数据缺口：利润测算缺失，尚无已保存的利润情景。'] : []),
    ]);

    const quoteLines = quotes.map((quote) => {
      const supplier = this.deps.profits.findSupplier(quote.supplierId);
      return `- ${supplier?.name ?? quote.supplierId}: ${quote.unitPrice} ${quote.currency}, MOQ ${quote.minimumOrderQuantity}`;
    });
    const sourcingText = entry.strategy?.sourcingRecommendations.length
      ? json({ quotes: quoteLines, recommendations: entry.strategy.sourcingRecommendations })
      : quoteLines.length > 0
        ? quoteLines.join('\n')
        : undefined;
    if (sourcingText === undefined) {
      warnings.push('数据缺口：尚无带证据的供应商报价或采购建议。');
    }
    const profitText =
      scenarios.length === 0
        ? undefined
        : scenarios
            .map(
              (scenario) =>
                `- ${scenario.name}: netProfit ${scenario.result.netProfit}, netMargin ${scenario.result.netMargin}, breakEvenPrice ${scenario.result.breakEvenPrice}`,
            )
            .join('\n');
    const entryText =
      entry.strategy === undefined
        ? `状态：conditional；缺口：${entry.missing.join('、') || '无'}`
        : json(entry.strategy);
    const title = `${detail.product.canonicalName} 六问研究报告`;
    const document: ReportDocument = {
      title,
      generatedAt: now.toISOString(),
      executiveSummary: [
        `产品：${detail.product.canonicalName}`,
        `市场：${input.market.name} (${input.market.id})；币种：${input.market.currency}`,
        `平台：${detail.summary.platforms.join('、') || '未指定'}`,
        `证据：${evidenceIds.length} 条`,
      ].join('\n'),
      opportunity: json({
        product: { name: detail.product.canonicalName, description: detail.product.description },
        keywords: detail.keywords
          .filter((link) => link.status === 'confirmed')
          .map((link) => link.term),
        opportunities: detail.opportunities,
      }),
      customers: json({
        status: customer.status,
        segments: customer.segments,
        painPoints: customer.painPoints,
        motivations: customer.motivations,
        warnings: customer.warnings,
        evidenceIds: customer.evidenceIds,
      }),
      market: json({
        status: demand.status,
        period,
        metrics: {
          searchDemand: demand.searchDemand,
          listingCount: demand.listingCount,
          reviewCount: demand.reviewCount,
          growthRate: demand.growthRate,
          medianPrice: demand.medianPrice,
          priceDistribution: demand.priceDistribution,
        },
        warnings: demand.warnings,
        evidenceIds: demand.evidenceIds,
      }),
      competition: json({
        status: competition.status,
        competitorCount: competition.competitorCount,
        topProducts: competition.topProducts,
        topSellers: competition.topSellers,
        concentrationHhi: competition.concentrationHhi,
        priceDistribution: competition.priceDistribution,
        differentiationOpportunities: competition.differentiationOpportunities,
        warnings: competition.warnings,
        evidenceIds: competition.evidenceIds,
      }),
      ...(profitText === undefined ? {} : { profit: profitText }),
      ...(sourcingText === undefined ? {} : { sourcing: sourcingText }),
      entryPlan: entryText,
      risks: warnings.length === 0 ? ['本报告结论仅基于本地持久化数据。'] : warnings,
      sources: evidenceRows.map((entryRow) => ({
        title: entryRow.fieldPath ?? entryRow.sourceId ?? entryRow.id,
        ...(entryRow.sourceUrl === undefined ? {} : { url: entryRow.sourceUrl }),
        ...(entryRow.observedAt === undefined ? {} : { note: entryRow.observedAt }),
      })),
      evidence: evidenceRows.map((entryRow) => ({
        id: entryRow.id,
        title: entryRow.fieldPath ?? entryRow.sourceId ?? entryRow.id,
        sourceType: entryRow.sourceType,
        ...(entryRow.sourceUrl === undefined ? {} : { sourceUrl: entryRow.sourceUrl }),
        ...(entryRow.observedAt === undefined ? {} : { observedAt: entryRow.observedAt }),
        ...(entryRow.confidence === undefined ? {} : { confidence: entryRow.confidence }),
        ...(entryRow.methodology === undefined ? {} : { summary: entryRow.methodology }),
      })),
      sectionEvidence: {
        market: demand.evidenceIds,
        competition: competition.evidenceIds,
        customers: customer.evidenceIds,
        entryPlan: entry.evidenceIds,
      },
    };
    return { title, document, evidenceIds };
  }
  static fromDatabase(db: DatabaseClient): ProductReportService {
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
    const profits = new ProfitRepository(db);
    const productService = new ProductService({
      db,
      products,
      links,
      listings,
      matches: new MatchRepository(db),
      profits,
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
    const analysis = new ProductAnalysisService({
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
      analysis,
      profits,
    });
    return new ProductReportService({
      products: productService,
      analysis,
      entryStrategy,
      profits,
      evidence: new EvidenceRepository(db),
    });
  }
}
