import type {
  Market,
  ProductCompetitionAnalysis,
  ProductCustomerAnalysis,
  ProductDemandAnalysis,
  ProductDetail,
  ProductEntryStrategy,
  Supplier,
  SupplierQuote,
} from '@product-scout/contracts';
import { generateMarketEntryStrategy } from '@product-scout/intelligence';

export interface EntryStrategyAnalysisPort {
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
}

export interface EntryStrategyServiceDeps {
  products: { get(id: string): ProductDetail | undefined };
  analysis: EntryStrategyAnalysisPort;
  profits: {
    listQuotesByProduct(productId: string): SupplierQuote[];
    findSupplier(id: string): Supplier | undefined;
  };
  now?: () => Date;
}

const PERIOD_DAYS = 365;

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

export class EntryStrategyService {
  constructor(private readonly deps: EntryStrategyServiceDeps) {}

  async getEntryStrategy(input: {
    productId: string;
    market: Market;
  }): Promise<ProductEntryStrategy> {
    const detail = this.deps.products.get(input.productId);
    if (detail === undefined) {
      throw new Error(`PRODUCT_NOT_FOUND: product ${input.productId} does not exist`);
    }
    const now = (this.deps.now ?? (() => new Date()))();
    const period = {
      start: new Date(now.getTime() - PERIOD_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      end: now.toISOString(),
    };
    const [demand, competition, customer] = await Promise.all([
      this.deps.analysis.getDemandAnalysis({
        productId: input.productId,
        market: input.market,
        period,
      }),
      this.deps.analysis.getCompetitionAnalysis({
        productId: input.productId,
        market: input.market,
      }),
      this.deps.analysis.getCustomerAnalysis({ productId: input.productId, market: input.market }),
    ]);

    const warnings = uniqueStrings([
      ...demand.warnings,
      ...competition.warnings,
      ...customer.warnings,
    ]);
    const allEvidence = uniqueStrings([
      ...demand.evidenceIds,
      ...competition.evidenceIds,
      ...customer.evidenceIds,
      ...detail.evidenceIds,
    ]);
    const missing: string[] = [];
    const distribution = competition.priceDistribution ?? demand.priceDistribution;

    if (distribution === undefined) {
      missing.push('price_distribution');
      return {
        productId: input.productId,
        marketId: input.market.id,
        status: 'conditional',
        missing,
        warnings,
        evidenceIds: allEvidence,
      };
    }
    if (distribution.currency !== input.market.currency) {
      missing.push('market_currency_price_distribution');
      return {
        productId: input.productId,
        marketId: input.market.id,
        status: 'conditional',
        missing,
        warnings,
        evidenceIds: allEvidence,
      };
    }
    if (distribution.evidenceIds.length === 0) {
      missing.push('price_evidence');
      return {
        productId: input.productId,
        marketId: input.market.id,
        status: 'conditional',
        missing,
        warnings,
        evidenceIds: allEvidence,
      };
    }

    const confirmedKeywords = detail.keywords
      .filter((link) => link.status === 'confirmed')
      .map((link) => link.term);
    const quotes = this.deps.profits.listQuotesByProduct(input.productId);
    const sourcingRecommendations = quotes.flatMap((quote) => {
      if (quote.evidenceId === undefined) return [];
      const supplier = this.deps.profits.findSupplier(quote.supplierId);
      if (supplier === undefined) return [];
      const leadTime = quote.leadTimeDays === undefined ? '' : `，交期 ${quote.leadTimeDays} 天`;
      return [
        {
          supplierId: supplier.id,
          quoteId: quote.id,
          rationale: `报价 ${quote.unitPrice} ${quote.currency}，MOQ ${quote.minimumOrderQuantity}${leadTime}（供应商 ${supplier.name}）`,
          evidenceIds: [quote.evidenceId],
        },
      ];
    });
    if (sourcingRecommendations.length === 0) missing.push('sourcing_quotes_with_evidence');
    if (competition.differentiationOpportunities.length === 0)
      missing.push('differentiation_opportunities');
    missing.push('marketing_plan');

    const concepts =
      competition.differentiationOpportunities.length > 0 && allEvidence.length > 0
        ? [
            {
              name: detail.product.canonicalName,
              description:
                detail.product.description?.trim() || `产品：${detail.product.canonicalName}`,
              differentiation: competition.differentiationOpportunities[0]!,
              evidenceIds:
                competition.evidenceIds.length > 0 ? [...competition.evidenceIds] : allEvidence,
            },
          ]
        : [];

    const actionPlan = [
      ...(sourcingRecommendations.length === 0
        ? [
            {
              id: 'collect-supplier-quotes',
              title: '补充带证据的供应商报价',
              status: 'pending' as const,
            },
          ]
        : []),
      {
        id: 'define-marketing-plan',
        title: '基于目标客户证据定义推广渠道与上市节奏',
        status: 'pending' as const,
      },
    ];

    const strategy = generateMarketEntryStrategy({
      opportunityId: detail.opportunities[0]?.opportunityId ?? detail.product.id,
      targetMarkets: [input.market.id],
      productConcepts: concepts,
      differentiationStrategies: [...competition.differentiationOpportunities],
      sourcingRecommendations,
      pricingStrategy: {
        currency: distribution.currency,
        targetPrice: distribution.median,
        minimumPrice: distribution.p25,
        maximumPrice: distribution.p75,
        rationale:
          competition.priceDistribution === undefined
            ? '基于自有 Listing 价格分布中位数（P25–P75 区间）'
            : '基于已确认竞品价格分布中位数（P25–P75 区间）',
        evidenceIds: [...distribution.evidenceIds],
      },
      listingStrategy: {
        titleTemplate: detail.product.canonicalName,
        keywords: confirmedKeywords,
        descriptionPoints: [...customer.painPoints, ...customer.motivations],
        evidenceIds: allEvidence,
      },
      marketingStrategy: { evidenceIds: [] },
      risks: uniqueStrings(warnings).map((warning) => ({
        category: 'data_quality',
        description: warning,
        severity: 'medium' as const,
        evidenceIds: [],
      })),
      actionPlan,
      evidenceIds: allEvidence,
      dataGaps: missing,
    });

    return {
      productId: input.productId,
      marketId: input.market.id,
      status: 'available',
      strategy,
      missing,
      warnings,
      evidenceIds: uniqueStrings([...allEvidence, ...(strategy.evidenceIds ?? [])]),
    };
  }
}
