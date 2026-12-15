import type {
  CustomerAnalysisSegment,
  ListingObservation,
  Market,
  ObservationTrend,
  ProductCompetitionAnalysis,
  ProductCustomerAnalysis,
  ProductDemandAnalysis,
  ProductMetric,
  ProductPriceDistribution,
  ProductReviewListResult,
  ProductReviewSummary,
  ReviewAnalysisState,
  ProductSeasonality,
} from '@product-scout/contracts';
import {
  type KeywordRepository,
  type ListingRecord,
  type NicheRepository,
  type ObservationRepository,
  type OpportunityRepository,
  type ProductCompetitorLinkRecord,
  type ProductKeywordLinkRecord,
  type ProductLinkRepository,
  type ProductRecord,
  type ProductRepository,
  type ReviewAspectRepository,
  type ReviewRecord,
  type ReviewRepository,
  type ListingRepository,
  type SocialCommentRecord,
  type SocialCommentRepository,
  type SocialPostListingRepository,
  type SocialPostRecord,
  type SocialPostRepository,
} from '@product-scout/database';
import { normalizeCountry } from '@product-scout/intelligence';
import type {
  analyzeCompetition,
  analyzeCustomerSegmentsDetailed,
  CompetitionListing,
  CompetitionResult,
  CompetitionReview,
  CountrySignal,
  extractCommentThemes,
  extractReviewThemes,
  KeywordSignal,
  KeywordObservationInput,
  MarketListingObservation,
  MarketMetrics,
  MetricValue,
  ObservationTrendMetric,
  ObservationTrendResult,
  SeasonalityResult,
  validateMarket,
} from '@product-scout/intelligence';
import { aggregateReviewAspects, computeObservationTrend } from '@product-scout/intelligence';
import { AppError } from '@product-scout/shared';

import { metricDefinitionsFor, productScope } from './analysis-scope.ts';
import {
  DIMENSION_SCORING_METHODS,
  scoreCompetitionHhi,
  scoreGrowthRate,
} from './opportunity-scoring.ts';
import type { TrendAnalysisPoint } from './keyword-trend-service.ts';
import type { OpportunityScoringService } from './opportunity-scoring-service.ts';
import type { ReviewAnalysisService } from './review-analysis-service.ts';

/**
 * Keyword reads needed to align a product's keyword cohort with a market.
 * The market lookup is optional so lightweight callers (and tests) can supply
 * only the observation reads; without it links are taken as already scoped.
 */
export type ProductAnalysisKeywordPort = Pick<KeywordRepository, 'listTrends'> & {
  listObservations: KeywordRepository['listObservations'];
  findById?: KeywordRepository['findById'];
};

/** Deterministic engines consumed by the ordered analysis tabs. */
export interface ProductAnalysisIntelligence {
  validateMarket: typeof validateMarket;
  analyzeCompetition: typeof analyzeCompetition;
  extractReviewThemes: typeof extractReviewThemes;
  extractCommentThemes: typeof extractCommentThemes;
  analyzeCustomerSegmentsDetailed: typeof analyzeCustomerSegmentsDetailed;
}

/** Persistence and engine dependencies of {@link ProductAnalysisService}. */
export interface ProductAnalysisDeps {
  products: ProductRepository;
  links: ProductLinkRepository;
  listings: ListingRepository;
  reviews: ReviewRepository;
  /** Persisted aspect mentions; absent in lightweight unit tests. */
  reviewAspects?: ReviewAspectRepository | undefined;
  /** Background job projection; absent in lightweight unit tests. */
  reviewAnalysis?: Pick<ReviewAnalysisService, 'summarizeListings'> | undefined;
  keywords: ProductAnalysisKeywordPort;
  /** Newest listing observation per listing, for review counts and evidence. */
  observations?: ObservationRepository;
  socialPostListings?: SocialPostListingRepository;
  socialPosts?: SocialPostRepository;
  socialComments?: SocialCommentRepository;
  /** Linked opportunities and their niches; used by competition analysis. */
  opportunities?: OpportunityRepository;
  niches?: NicheRepository;
  /** Writes evidence-backed dimension assessments; analysis never fails on it. */
  scoring?: Pick<OpportunityScoringService, 'replaceProductDimension'> | undefined;
  /** Deterministic clock for assessment timestamps. */
  now?: (() => string) | undefined;
  /** Unified keyword trend analysis series; absent in lightweight unit tests. */
  trends?:
    | {
        getAnalysisSeries(input: {
          keywordIds: readonly string[];
          from?: string;
          to?: string;
        }): TrendAnalysisPoint[];
      }
    | undefined;
  intelligence: ProductAnalysisIntelligence;
}

/** Resolved inputs shared by demand, competition and customer analysis. */
export interface ProductAnalysisScope {
  product: ProductRecord;
  market: Market;
  period: { start: string; end: string };
  ownListings: ListingRecord[];
  keywords: {
    confirmed: ProductKeywordLinkRecord[];
    proposed: ProductKeywordLinkRecord[];
  };
  competitors: {
    confirmed: ProductCompetitorLinkRecord[];
    proposed: ProductCompetitorLinkRecord[];
  };
  ownReviews: ReviewRecord[];
  competitorReviews: ReviewRecord[];
  socialPosts: SocialPostRecord[];
  comments: SocialCommentRecord[];
  warnings: string[];
  evidenceIds: string[];
}

export interface ProductAnalysisScopeInput {
  productId: string;
  market: Market;
  period: { start: string; end: string };
}

/** Warning codes; the renderer maps them through its i18n catalog. */
export const PRODUCT_ANALYSIS_WARNINGS = {
  noOwnListings: 'product.noOwnListings',
  keywordsMissing: 'product.keywordsMissing',
  keywordNotTaggedToMarket: 'product.keywordNotTaggedToMarket',
  competitorsMissing: 'product.competitorsMissing',
  reviewsMissing: 'product.reviewsMissing',
  reviewsWithoutEvidence: 'product.reviewsWithoutEvidence',
  reviewSampleTruncated: 'product.reviewSampleTruncated',
  priceSignalsMissing: 'product.priceSignalsMissing',
  marketCurrencyMismatch: 'product.marketCurrencyMismatch',
  mixedCurrencies: 'product.mixedCurrencies',
  customerCompetitorCohort: 'product.customerCompetitorCohort',
  socialCommentsIncluded: 'product.socialCommentsIncluded',
} as const;

/** Upper bound on reviews analyzed per drawer request; the UI is a summary, not a dump. */
const REVIEW_SUMMARY_LIMIT = 500;

/** Competition and customer analysis are not period-scoped; scope resolution still needs bounds. */
const UNBOUNDED_PERIOD = {
  start: '1970-01-01T00:00:00.000Z',
  end: '9999-12-31T23:59:59.999Z',
};

/**
 * Resolves the evidence-scoped inputs of product-level analysis.
 *
 * Only confirmed keyword and competitor links feed the engines; proposed links
 * stay visible in the scope but are never treated as facts. Own listings are
 * always excluded from the competitor set, and every returned evidence id comes
 * from a persisted row rather than being generated.
 */
export class ProductAnalysisService {
  private readonly deps: ProductAnalysisDeps;

  constructor(deps: ProductAnalysisDeps) {
    this.deps = deps;
  }

  private scoringNow(): string {
    return (this.deps.now ?? (() => new Date().toISOString()))();
  }

  private safeScoring(
    label: string,
    action: (scoring: NonNullable<ProductAnalysisDeps['scoring']>) => void,
  ): void {
    const scoring = this.deps.scoring;
    if (scoring === undefined) return;
    try {
      action(scoring);
    } catch (error) {
      // Assessment writes are derivative; never block the analysis result.
      console.warn(`[product-analysis] failed to record ${label} assessment`, error);
    }
  }

  private syncDemandScoring(productId: string, result: ProductDemandAnalysis): void {
    this.safeScoring('growth', (scoring) => {
      const metric = result.growthRate;
      if (
        metric !== undefined &&
        metric.unit === 'ratio' &&
        Number.isFinite(metric.value) &&
        metric.evidenceIds.length > 0
      ) {
        scoring.replaceProductDimension(productId, 'growth', {
          score: scoreGrowthRate(metric.value),
          confidence: metric.confidence,
          evidenceIds: metric.evidenceIds,
          method: DIMENSION_SCORING_METHODS.growth,
          assessedAt: this.scoringNow(),
        });
      } else {
        scoring.replaceProductDimension(productId, 'growth', undefined);
      }
    });
  }

  private syncCompetitionScoring(productId: string, result: ProductCompetitionAnalysis): void {
    this.safeScoring('competition', (scoring) => {
      const rawHhi = result.concentrationHhi;
      let normalizedHhi: number | undefined;
      if (rawHhi !== undefined && Number.isFinite(rawHhi) && rawHhi >= 0) {
        // The competition engine reports HHI on the 0–10,000 scale; assessments
        // use the normalized 0–1 ratio required by the scoring methodology.
        if (rawHhi <= 1) {
          normalizedHhi = rawHhi;
        } else if (rawHhi <= 10_000) {
          normalizedHhi = rawHhi / 10_000;
        }
      }
      const evidenceIds = result.evidenceIds.filter((id) => id.trim().length > 0);
      if (normalizedHhi !== undefined && evidenceIds.length > 0) {
        scoring.replaceProductDimension(productId, 'competition', {
          score: scoreCompetitionHhi(normalizedHhi),
          confidence: result.confidence,
          evidenceIds,
          method: DIMENSION_SCORING_METHODS.competition,
          assessedAt: this.scoringNow(),
        });
      } else {
        scoring.replaceProductDimension(productId, 'competition', undefined);
      }
    });
  }

  async resolveScope(input: ProductAnalysisScopeInput): Promise<ProductAnalysisScope> {
    const product = this.deps.products.findById(input.productId);
    if (product === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_NOT_FOUND: product ${input.productId} does not exist`,
        { context: { productId: input.productId } },
      );
    }

    const warnings: string[] = [];

    const ownListings = this.deps.listings.listByProduct(product.id);
    const ownListingIds = new Set(ownListings.map((listing) => listing.id));

    // A competitor must never be the product itself, even when a stale link
    // survived a split or a manual edit.
    const competitorLinks = this.deps.links
      .listCompetitors(product.id)
      .filter((link) => !ownListingIds.has(link.listingId));
    const confirmedCompetitors = competitorLinks.filter((link) => link.status === 'confirmed');
    const proposedCompetitors = competitorLinks.filter((link) => link.status === 'proposed');

    const {
      confirmed: confirmedKeywords,
      proposed: proposedKeywords,
      untagged,
    } = this.resolveKeywordLinks(product.id, input.market);
    if (untagged > 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.keywordNotTaggedToMarket);
    }

    const ownReviews = ownListings.flatMap((listing) =>
      this.deps.reviews.listByListing(listing.id),
    );
    const competitorReviews = confirmedCompetitors.flatMap((link) =>
      this.deps.reviews.listByListing(link.listingId),
    );

    const socialPostListings =
      ownListings.length === 0
        ? []
        : (this.deps.socialPostListings?.listByListingIds([...ownListingIds]) ?? []);
    const postIds = [...new Set(socialPostListings.map((link) => link.postId))];
    const socialPosts =
      postIds.length === 0 ? [] : (this.deps.socialPosts?.findByIds(postIds) ?? []);
    const comments =
      this.deps.socialComments === undefined
        ? []
        : socialPosts.flatMap((post) => this.deps.socialComments?.listByPost(post.id) ?? []);

    if (ownListings.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.noOwnListings);
    }
    if (confirmedKeywords.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.keywordsMissing);
    }
    if (confirmedCompetitors.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.competitorsMissing);
    }
    if (ownReviews.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.reviewsMissing);
    }

    const evidenceIds = uniqueEvidenceIds([
      ...this.collectListingObservationEvidence(ownListings),
      ...this.collectListingObservationEvidence(
        confirmedCompetitors
          .map((link) => this.deps.listings.findById(link.listingId))
          .filter((listing): listing is ListingRecord => listing !== undefined),
      ),
      ...ownReviews.map((review) => review.evidenceId),
      ...competitorReviews.map((review) => review.evidenceId),
      ...socialPostListings.map((link) => link.evidenceId),
      ...socialPosts.map((post) => post.evidenceId),
      ...comments.map((comment) => comment.evidenceId),
    ]);

    return {
      product,
      market: input.market,
      period: { start: input.period.start, end: input.period.end },
      ownListings,
      keywords: { confirmed: confirmedKeywords, proposed: proposedKeywords },
      competitors: { confirmed: confirmedCompetitors, proposed: proposedCompetitors },
      ownReviews,
      competitorReviews,
      socialPosts,
      comments,
      warnings,
      evidenceIds,
    };
  }

  /**
   * Demand and trend metrics for the confirmed keyword cohort and own listings.
   *
   * Only confirmed keywords enter the market engine. Without them the analysis
   * stays `insufficient_data` instead of borrowing unrelated global demand.
   * Listings priced in another currency keep their review signals and evidence
   * but are excluded from the price metrics.
   */
  async getDemandAnalysis(input: ProductAnalysisScopeInput): Promise<ProductDemandAnalysis> {
    const scope = await this.resolveScope(input);
    const outputScope = productScope(scope.product.id, input.market.id);
    const period = { start: input.period.start, end: input.period.end };
    const keywordIds = uniqueStrings(scope.keywords.confirmed.map((link) => link.keywordId));
    const observationsPort = this.deps.observations;
    const observationPoints =
      observationsPort === undefined
        ? []
        : scope.ownListings.flatMap((listing) =>
            observationsPort
              .listByListing(listing.id, { from: period.start, to: period.end })
              .map((observation) => ({
                listingId: listing.id,
                observedAt: observation.observedAt,
                ...(observation.reviewCount === undefined
                  ? {}
                  : { reviewCount: observation.reviewCount }),
                ...(observation.evidenceId === undefined
                  ? {}
                  : { evidenceId: observation.evidenceId }),
              })),
          );
    const observedTrend = mergeObservationTrend(
      computeObservationTrend({ period, observations: observationPoints }),
    );

    // Prices only compare inside one currency; say so instead of silently
    // dropping the listings priced in another one.
    const ownCurrencies = uniqueStrings(
      scope.ownListings
        .map((listing) => listing.currency)
        .filter((currency): currency is string => currency !== undefined && currency.length > 0),
    );
    const warnings = [...scope.warnings];
    if (ownCurrencies.some((currency) => currency !== input.market.currency)) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.marketCurrencyMismatch);
    }
    if (ownCurrencies.length > 1) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.mixedCurrencies);
    }

    if (keywordIds.length === 0) {
      const hasObservedTrend =
        observedTrend.reviewVelocity !== undefined || observedTrend.reviewGrowthRate !== undefined;
      const result: ProductDemandAnalysis = {
        status: hasObservedTrend ? 'partial' : 'insufficient_data',
        marketId: input.market.id,
        period,
        observedTrend,
        trendPoints: [],
        warnings: uniqueStrings([...warnings, ...observedTrend.warnings]),
        evidenceIds: uniqueEvidenceIds([...scope.evidenceIds, ...observedTrend.evidenceIds]),
        scope: outputScope,
        metricDefinitions: metricDefinitionsFor(outputScope),
      };
      this.syncDemandScoring(input.productId, result);
      return result;
    }

    const latestByListing = new Map(
      scope.ownListings.map((listing) => [listing.id, this.latestObservation(listing.id)]),
    );
    const listingEvidence = uniqueEvidenceIds(
      [...latestByListing.values()].map((observation) => observation?.evidenceId),
    );

    const listings: MarketListingObservation[] = scope.ownListings.map((listing) => {
      const latest = latestByListing.get(listing.id);
      const price = listing.currency === input.market.currency ? listing.price : undefined;
      const evidenceId = latest?.evidenceId;
      return {
        ...(latest?.reviewCount === undefined ? {} : { reviewCount: latest.reviewCount }),
        ...(price === undefined ? {} : { price }),
        ...(evidenceId === undefined ? {} : { evidenceIds: [evidenceId] }),
      };
    });

    const analysisSeries = this.deps.trends?.getAnalysisSeries({
      keywordIds,
      from: period.start,
      to: period.end,
    });
    const keywordObservations: KeywordObservationInput[] =
      analysisSeries === undefined
        ? this.deps.keywords.listObservations(keywordIds).map((observation) => ({
            keywordId: observation.keywordId,
            observedAt: observation.observedAt,
            ...(observation.searchVolume === undefined
              ? {}
              : { searchVolume: observation.searchVolume }),
            ...(observation.trendIndex === undefined
              ? {}
              : { trendIndex: observation.trendIndex }),
            ...(observation.evidenceId === undefined
              ? {}
              : { evidenceIds: [observation.evidenceId] }),
          }))
        : analysisSeries.map((row) => ({
            keywordId: row.keywordId,
            observedAt: row.observedAt,
            ...(row.searchVolume === undefined ? {} : { searchVolume: row.searchVolume }),
            ...(row.trendIndex === undefined ? {} : { trendIndex: row.trendIndex }),
            sourceId: row.sourceId,
            sourceType: row.sourceType,
            ...(row.evidenceIds.length === 0 ? {} : { evidenceIds: row.evidenceIds }),
          }));

    const trendPoints = this.deps.keywords.listTrends({ keywordIds }).map((trend) => ({
      keywordId: trend.keywordId,
      periodStart: trend.periodStart,
      periodEnd: trend.periodEnd,
      value: trend.value,
      ...(trend.evidenceId === undefined ? {} : { evidenceId: trend.evidenceId }),
    }));

    const metrics = this.deps.intelligence.validateMarket({
      nicheId: scope.product.id,
      market: input.market.id,
      period,
      listings,
      keywordObservations,
      salesEstimates: [],
      evidenceIds: listingEvidence,
      currency: input.market.currency,
    });

    const priceDistribution =
      metrics.priceDistribution === undefined
        ? undefined
        : {
            currency: metrics.priceDistribution.currency,
            sampleSize: metrics.priceDistribution.sampleSize,
            min: metrics.priceDistribution.min,
            max: metrics.priceDistribution.max,
            median: metrics.priceDistribution.median,
            p25: metrics.priceDistribution.p25,
            p75: metrics.priceDistribution.p75,
            confidence: metrics.priceDistribution.confidence,
            evidenceIds: [...metrics.priceDistribution.evidenceIds],
          };
    const seasonality =
      metrics.seasonality === undefined ? undefined : toProductSeasonality(metrics.seasonality);

    const result: ProductDemandAnalysis = {
      status: metrics.status,
      marketId: input.market.id,
      period,
      ...(metrics.searchDemand === undefined
        ? {}
        : { searchDemand: toProductMetric(metrics.searchDemand) }),
      ...(metrics.listingCount === undefined
        ? {}
        : { listingCount: toProductMetric(metrics.listingCount) }),
      ...(metrics.reviewCount === undefined
        ? {}
        : { reviewCount: toProductMetric(metrics.reviewCount) }),
      ...(metrics.growthRate === undefined
        ? {}
        : { growthRate: toProductMetric(metrics.growthRate) }),
      ...(metrics.medianPrice === undefined
        ? {}
        : { medianPrice: toProductMetric(metrics.medianPrice) }),
      ...(priceDistribution === undefined ? {} : { priceDistribution }),
      ...(seasonality === undefined ? {} : { seasonality }),
      observedTrend,
      trendPoints,
      warnings: uniqueStrings([...warnings, ...metrics.warnings, ...observedTrend.warnings]),
      evidenceIds: uniqueEvidenceIds([
        ...listingEvidence,
        ...collectMetricEvidence(metrics),
        ...trendPoints.map((point) => point.evidenceId),
        ...observedTrend.evidenceIds,
      ]),
      scope: outputScope,
      metricDefinitions: metricDefinitionsFor(outputScope),
    };
    this.syncDemandScoring(input.productId, result);
    return result;
  }

  /**
   * Competition metrics over the confirmed competitor set.
   *
   * Only confirmed competitor links are analyzed and own listings are never
   * part of the set. Concentration is always reported as review concentration;
   * review volume is not a sales share.
   */
  async getCompetitionAnalysis(input: {
    productId: string;
    market: Market;
  }): Promise<ProductCompetitionAnalysis> {
    const scope = await this.resolveScope({
      productId: input.productId,
      market: input.market,
      period: UNBOUNDED_PERIOD,
    });
    const outputScope = productScope(scope.product.id, input.market.id);
    const confirmed = scope.competitors.confirmed;

    if (confirmed.length === 0) {
      const result: ProductCompetitionAnalysis = {
        status: 'insufficient_data',
        marketId: input.market.id,
        competitorSource: 'none',
        competitorCount: 0,
        topProducts: [],
        topSellers: [],
        differentiationOpportunities: [],
        confidence: 0,
        warnings: uniqueStrings(
          scope.warnings.filter(
            (warning) => warning === PRODUCT_ANALYSIS_WARNINGS.competitorsMissing,
          ),
        ),
        evidenceIds: [],
        scope: outputScope,
        metricDefinitions: metricDefinitionsFor(outputScope),
      };
      this.syncCompetitionScoring(input.productId, result);
      return result;
    }

    const competitorListings = uniqueListings(
      confirmed.map((link) => this.deps.listings.findById(link.listingId)),
    );
    const latestByListing = new Map(
      competitorListings.map((listing) => [listing.id, this.latestObservation(listing.id)]),
    );
    const listings: CompetitionListing[] = competitorListings.map((listing) => {
      const latest = latestByListing.get(listing.id);
      return {
        id: listing.id,
        platform: listing.platformId,
        externalId: listing.externalId,
        title: listing.title,
        ...(listing.price === undefined
          ? {}
          : {
              price: {
                amount: listing.price,
                ...(listing.currency === undefined ? {} : { currency: listing.currency }),
              },
            }),
        ...(latest?.reviewCount === undefined ? {} : { reviewCount: latest.reviewCount }),
        ...(listing.sellerId === undefined ? {} : { seller: { externalId: listing.sellerId } }),
        attributes: listing.attributes,
      };
    });

    const listingEvidence = uniqueEvidenceIds(
      [...latestByListing.values()].map((observation) => observation?.evidenceId),
    );
    const reviewEvidence = uniqueEvidenceIds(
      scope.competitorReviews.map((review) => review.evidenceId),
    );
    const reviews: CompetitionReview[] = scope.competitorReviews.map((review) => ({
      id: review.id,
      listingId: review.listingId,
      content: review.content,
    }));

    const result = this.deps.intelligence.analyzeCompetition({
      nicheId: scope.product.id,
      listings,
      reviews,
      evidenceIds: uniqueEvidenceIds([...listingEvidence, ...reviewEvidence]),
    });

    const priceDistribution = toProductPriceDistribution(result);
    const concentration = result.concentration;
    const warnings = uniqueStrings([
      ...scope.warnings.filter(
        (warning) => warning === PRODUCT_ANALYSIS_WARNINGS.competitorsMissing,
      ),
      ...(result.warnings ?? []).map((warning) => warning.message),
    ]);

    const analysisResult: ProductCompetitionAnalysis = {
      status:
        competitorListings.length === 0
          ? 'insufficient_data'
          : warnings.length > 0
            ? 'partial'
            : 'ok',
      marketId: input.market.id,
      competitorSource: competitorSource(confirmed),
      competitorCount: listings.length,
      ...(result.sellerCount === undefined ? {} : { sellerCount: result.sellerCount }),
      ...(priceDistribution === undefined ? {} : { priceDistribution }),
      topProducts: [...result.topProducts],
      topSellers: [...result.topSellers],
      ...(concentration === undefined
        ? {}
        : {
            concentrationBasis: 'review_concentration' as const,
            concentrationHhi: concentration.hhi,
            topShare: concentration.topShare,
            reviewVolumeBasis: concentration.volumeBasis,
          }),
      productSimilarity: result.productSimilarity,
      differentiationOpportunities: [...result.differentiationOpportunities],
      confidence: result.confidence,
      warnings,
      evidenceIds: uniqueEvidenceIds([
        ...listingEvidence,
        ...reviewEvidence,
        ...result.evidenceIds,
      ]),
      scope: outputScope,
      metricDefinitions: metricDefinitionsFor(outputScope),
    };
    this.syncCompetitionScoring(input.productId, analysisResult);
    return analysisResult;
  }

  /**
   * Customer segments from the product's own reviews and confirmed keywords.
   *
   * Competitor reviews are never borrowed: without own evidence the result is
   * `insufficient_data`. Country and keyword signals carry the persisted
   * evidence ids that produced them, and price sensitivity is left unknown with
   * an explicit warning rather than fabricated.
   */
  async getCustomerAnalysis(input: {
    productId: string;
    market: Market;
  }): Promise<ProductCustomerAnalysis> {
    const scope = await this.resolveScope({
      productId: input.productId,
      market: input.market,
      period: UNBOUNDED_PERIOD,
    });
    const outputScope = productScope(scope.product.id, input.market.id);
    const warnings = scope.warnings.filter(
      (warning) => warning !== PRODUCT_ANALYSIS_WARNINGS.competitorsMissing,
    );
    const groundedReviews = scope.ownReviews.filter(
      (review): review is ReviewRecord & { evidenceId: string } =>
        review.evidenceId !== undefined && review.evidenceId.trim().length > 0,
    );
    const competitorGrounded = scope.competitorReviews.filter(
      (review): review is ReviewRecord & { evidenceId: string } =>
        review.evidenceId !== undefined && review.evidenceId.trim().length > 0,
    );
    // Own reviews always win; competitor reviews are only used as an explicit
    // cohort fallback when there are no grounded own reviews, never mixed in.
    const useCompetitor = groundedReviews.length === 0 && competitorGrounded.length > 0;
    if (
      groundedReviews.length < scope.ownReviews.length ||
      (groundedReviews.length === 0 && competitorGrounded.length < scope.competitorReviews.length)
    ) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.reviewsWithoutEvidence);
    }

    const selectedReviews = useCompetitor ? competitorGrounded : groundedReviews;
    const evidenceSource: 'own_reviews' | 'competitor_reviews' = useCompetitor
      ? 'competitor_reviews'
      : 'own_reviews';
    if (useCompetitor) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.customerCompetitorCohort);
    }

    const socialInputs = scope.comments
      .filter(
        (comment): comment is SocialCommentRecord & { text: string; evidenceId: string } =>
          typeof comment.text === 'string' &&
          comment.text.trim().length > 0 &&
          typeof comment.evidenceId === 'string' &&
          comment.evidenceId.trim().length > 0,
      )
      .map((comment) => ({ content: comment.text, evidenceId: comment.evidenceId }));
    const socialThemes =
      socialInputs.length === 0 ? [] : this.deps.intelligence.extractCommentThemes(socialInputs);
    if (socialThemes.length > 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.socialCommentsIncluded);
    }
    const outputSocialThemes = socialThemes.map(({ theme, count, evidenceIds }) => ({
      theme,
      count,
      evidenceIds,
    }));

    if (selectedReviews.length === 0) {
      return {
        status: 'insufficient_data',
        marketId: input.market.id,
        segments: [],
        painPoints: [],
        motivations: [],
        countryDistribution: [],
        socialThemes: outputSocialThemes,
        confidence: 0,
        warnings: uniqueStrings(warnings),
        evidenceIds: uniqueEvidenceIds(outputSocialThemes.flatMap((theme) => theme.evidenceIds)),
        scope: outputScope,
      };
    }

    const reviewThemes = this.deps.intelligence.extractReviewThemes(
      selectedReviews.map((review) => ({
        id: review.id,
        content: review.content,
        rating: review.rating,
        evidenceId: review.evidenceId,
      })),
    );

    const countryGroups = new Map<
      string,
      { country: string; count: number; evidenceIds: string[] }
    >();
    for (const review of selectedReviews) {
      const country = normalizeCountry(review.country);
      if (country === undefined) {
        continue;
      }
      const existing = countryGroups.get(country);
      if (existing === undefined) {
        countryGroups.set(country, {
          country,
          count: 1,
          evidenceIds: [review.evidenceId],
        });
      } else {
        existing.count += 1;
        existing.evidenceIds.push(review.evidenceId);
      }
    }
    const countryDistribution = [...countryGroups.values()]
      .map((group) => ({
        country: group.country,
        count: group.count,
        evidenceIds: uniqueEvidenceIds(group.evidenceIds),
      }))
      .sort((left, right) => right.count - left.count || left.country.localeCompare(right.country));
    const countrySignals: CountrySignal[] = countryDistribution.map(
      ({ country, count, evidenceIds }) => ({ country, count, evidenceIds }),
    );

    const confirmedKeywords = scope.keywords.confirmed;
    const keywordIds = uniqueStrings(confirmedKeywords.map((link) => link.keywordId));
    const observations =
      keywordIds.length === 0 ? [] : this.deps.keywords.listObservations(keywordIds);
    const keywordSignals: KeywordSignal[] = [];
    for (const link of confirmedKeywords) {
      const keyword = this.deps.keywords.findById?.(link.keywordId);
      if (keyword === undefined) {
        continue;
      }
      const evidenceIds = uniqueEvidenceIds(
        observations
          .filter((observation) => observation.keywordId === link.keywordId)
          .map((observation) => observation.evidenceId),
      );
      if (evidenceIds.length === 0) {
        continue;
      }
      keywordSignals.push({
        keyword: keyword.term,
        count: Math.max(1, evidenceIds.length),
        evidenceIds,
        kind: 'interest',
      });
    }

    const analysis = this.deps.intelligence.analyzeCustomerSegmentsDetailed({
      countrySignals,
      reviewThemes: [...reviewThemes, ...socialThemes],
      keywordSignals,
      evidenceIds: uniqueEvidenceIds([
        ...selectedReviews.map((review) => review.evidenceId),
        ...socialThemes.flatMap((theme) => theme.evidenceIds),
        ...keywordSignals.flatMap((signal) => signal.evidenceIds),
      ]),
      priceSignals: [],
    });
    warnings.push(PRODUCT_ANALYSIS_WARNINGS.priceSignalsMissing);

    const segments: CustomerAnalysisSegment[] = analysis.segments.map((segment) => ({
      name: segment.name,
    }));
    const painPoints = uniqueStrings(analysis.segments.flatMap((segment) => segment.painPoints));
    const motivations = uniqueStrings(
      analysis.segments.flatMap((segment) => segment.purchaseMotivations),
    );
    const evidenceIds = uniqueEvidenceIds([
      ...selectedReviews.map((review) => review.evidenceId),
      ...outputSocialThemes.flatMap((theme) => theme.evidenceIds),
      ...keywordSignals.flatMap((signal) => signal.evidenceIds),
      ...analysis.segments.flatMap((segment) => segment.evidenceIds),
    ]);
    const confidence =
      analysis.segments.length === 0
        ? 0
        : Math.max(...analysis.segments.map((segment) => segment.confidence));
    const allWarnings = uniqueStrings([
      ...warnings,
      ...analysis.warnings.map((warning) => warning.message),
    ]);

    return {
      status:
        segments.length === 0 ? 'insufficient_data' : allWarnings.length > 0 ? 'partial' : 'ok',
      marketId: input.market.id,
      segments,
      painPoints,
      motivations,
      countryDistribution,
      socialThemes: outputSocialThemes,
      evidenceSource,
      confidence,
      warnings: allWarnings,
      evidenceIds,
      scope: outputScope,
    };
  }

  /**
   * Review drawer summary: rating distribution plus evidence-backed themes.
   *
   * Only persisted review rows are counted. Ratings outside 1–5 are treated as
   * unrated and excluded from the average/distribution. Themes use only reviews
   * with an evidence id; the rest still count toward the distribution but
   * produce a warning instead of unsourced themes.
   */
  async getReviewSummary(
    productId: string,
    options: { listingId?: string | undefined } = {},
  ): Promise<ProductReviewSummary> {
    if (this.deps.products.findById(productId) === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_NOT_FOUND: product ${productId} does not exist`,
        { context: { productId } },
      );
    }

    const productListings = this.deps.listings.listByProduct(productId);
    const listings =
      options.listingId === undefined
        ? productListings
        : productListings.filter((listing) => listing.id === options.listingId);
    if (options.listingId !== undefined && listings.length === 0) {
      throw new AppError(
        'INVALID_INPUT',
        `LISTING_NOT_FOUND: listing ${options.listingId} does not belong to product ${productId}`,
        { context: { productId, listingId: options.listingId } },
      );
    }
    const allReviews = listings.flatMap((listing) => this.deps.reviews.listByListing(listing.id));
    const analyzed = allReviews.slice(0, REVIEW_SUMMARY_LIMIT);
    const warnings: string[] = [];

    if (allReviews.length === 0) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.reviewsMissing);
    }
    if (allReviews.length > REVIEW_SUMMARY_LIMIT) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.reviewSampleTruncated);
    }

    const grounded = analyzed.filter(
      (review): review is ReviewRecord & { evidenceId: string } =>
        review.evidenceId !== undefined && review.evidenceId.trim().length > 0,
    );
    if (grounded.length < analyzed.length) {
      warnings.push(PRODUCT_ANALYSIS_WARNINGS.reviewsWithoutEvidence);
    }

    const rated = analyzed.filter((review) => review.rating >= 1 && review.rating <= 5);
    const averageRating =
      rated.length === 0
        ? undefined
        : rated.reduce((sum, review) => sum + review.rating, 0) / rated.length;
    // All five buckets are always returned; a missing bucket is an honest zero,
    // not a deleted row. Ratios use only rated reviews.
    const ratingDistribution = [5, 4, 3, 2, 1].map((rating) => {
      const count = rated.filter((review) => review.rating === rating).length;
      return {
        rating,
        count,
        ratio: rated.length === 0 ? 0 : Math.round((count / rated.length) * 1000) / 1000,
      };
    });

    const themes =
      grounded.length === 0
        ? []
        : this.deps.intelligence
            .extractReviewThemes(
              grounded.map((review) => ({
                id: review.id,
                content: review.content,
                rating: review.rating,
                evidenceId: review.evidenceId,
              })),
            )
            .map((theme) => ({
              name: theme.theme,
              sentiment: theme.sentiment,
              count: theme.count,
              evidenceIds: theme.evidenceIds,
            }));

    const latestObservations = listings.map((listing) => this.latestObservation(listing.id));
    const declaredCounts = latestObservations
      .map((observation) => observation?.reviewCount)
      .filter((count): count is number => count !== undefined);
    const declaredReviewCount =
      declaredCounts.length === 0
        ? undefined
        : declaredCounts.reduce((sum, count) => sum + count, 0);
    const reviewCoverage = listings.length === 0 ? 0 : declaredCounts.length / listings.length;

    // Declared ratings are platform aggregates, not a sample. Weight them by
    // the declared review count so a listing with 1 review cannot outweigh one
    // with 1,000; a zero or missing count falls back to equal weight.
    const declaredRatings = latestObservations.filter(
      (observation): observation is NonNullable<typeof observation> =>
        observation?.rating !== undefined && observation.rating >= 1 && observation.rating <= 5,
    );
    const ratingWeight = (observation: (typeof declaredRatings)[number]): number =>
      observation.reviewCount === undefined || observation.reviewCount <= 0
        ? 1
        : observation.reviewCount;
    const ratingWeightTotal = declaredRatings.reduce(
      (sum, observation) => sum + ratingWeight(observation),
      0,
    );
    const declaredAverageRating =
      ratingWeightTotal === 0
        ? undefined
        : declaredRatings.reduce(
            (sum, observation) => sum + (observation.rating ?? 0) * ratingWeight(observation),
            0,
          ) / ratingWeightTotal;
    const listingIds = listings.map((listing) => listing.id);
    const aspectMentions = this.deps.reviewAspects?.listMentionsByListingIds(listingIds) ?? [];
    const aspects = aggregateReviewAspects(
      aspectMentions.map((mention) => ({
        reviewId: mention.reviewId,
        aspectId: mention.aspectId,
        sentiment: mention.sentiment,
        sentimentScore: mention.sentimentScore,
        confidence: mention.confidence,
        quote: mention.quote,
        method: mention.method,
      })),
    );
    const analysis: ReviewAnalysisState = this.deps.reviewAnalysis?.summarizeListings(
      listingIds,
    ) ?? {
      status: 'idle',
      analyzedReviews: 0,
      totalReviews: 0,
      pendingLlmReviews: 0,
      method: 'rule',
      llmStatus: 'not_needed',
      warnings: [],
    };
    const hasAnySignal =
      allReviews.length > 0 ||
      declaredAverageRating !== undefined ||
      declaredReviewCount !== undefined;

    return {
      status: !hasAnySignal ? 'insufficient_data' : warnings.length === 0 ? 'ok' : 'partial',
      collectedReviewCount: allReviews.length,
      ...(declaredReviewCount === undefined ? {} : { declaredReviewCount }),
      ...(declaredAverageRating === undefined ? {} : { declaredAverageRating }),
      reviewCoverage,
      ...(averageRating === undefined ? {} : { averageRating }),
      ratingDistribution,
      aspects,
      analysis,
      themes,
      warnings: uniqueStrings(warnings),
      evidenceIds: uniqueEvidenceIds([
        ...grounded.map((review) => review.evidenceId),
        ...themes.flatMap((theme) => theme.evidenceIds),
      ]),
    };
  }

  /**
   * Persisted review rows across the product's listings, newest first.
   *
   * The product must exist; an empty review table is an honest empty page, not
   * an error. Listing context travels with each row so the UI can link back.
   */
  async listReviews(
    productId: string,
    options: { limit?: number | undefined; offset?: number | undefined } = {},
  ): Promise<ProductReviewListResult> {
    if (this.deps.products.findById(productId) === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_NOT_FOUND: product ${productId} does not exist`,
        { context: { productId } },
      );
    }

    const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 50)));
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));
    const page = this.deps.reviews.listByProduct(productId, { limit, offset });

    return {
      total: page.total,
      items: page.items.map((review) => ({
        id: review.id,
        listingId: review.listingId,
        platform: review.platform,
        listingTitle: review.listingTitle,
        listingUrl: review.listingUrl,
        rating: review.rating,
        content: review.content,
        createdAt: review.createdAt,
        ...(review.collectedAt === undefined ? {} : { collectedAt: review.collectedAt }),
      })),
    };
  }

  /**
   * Splits links by review status and drops keywords that belong to another
   * market. An untagged keyword cannot be proven to match, so it is excluded
   * with a warning instead of being silently used.
   */
  private resolveKeywordLinks(
    productId: string,
    market: Market,
  ): {
    confirmed: ProductKeywordLinkRecord[];
    proposed: ProductKeywordLinkRecord[];
    untagged: number;
  } {
    const links = this.deps.links.listKeywords(productId);
    const findKeyword = this.deps.keywords.findById?.bind(this.deps.keywords);
    if (findKeyword === undefined) {
      return {
        confirmed: links.filter((link) => link.status === 'confirmed'),
        proposed: links.filter((link) => link.status === 'proposed'),
        untagged: 0,
      };
    }

    const confirmed: ProductKeywordLinkRecord[] = [];
    const proposed: ProductKeywordLinkRecord[] = [];
    let untagged = 0;
    for (const link of links) {
      const keyword = findKeyword(link.keywordId);
      if (keyword === undefined) {
        // Dangling link: the keyword row no longer exists, so it is no input.
        continue;
      }
      if (keyword.marketId === undefined || keyword.marketId.length === 0) {
        untagged += 1;
        continue;
      }
      if (keyword.marketId !== market.id) {
        continue;
      }
      if (link.status === 'confirmed') {
        confirmed.push(link);
      } else {
        proposed.push(link);
      }
    }
    return { confirmed, proposed, untagged };
  }

  /** Newest persisted observation for a listing, if observations are wired. */
  private latestObservation(listingId: string): ListingObservation | undefined {
    return this.deps.observations?.latestForListing(listingId);
  }

  /** Evidence carried by the newest observation of each supplied listing. */
  private collectListingObservationEvidence(listings: readonly ListingRecord[]): string[] {
    const observations = this.deps.observations;
    if (observations === undefined) {
      return [];
    }
    return listings.flatMap((listing) => {
      const evidenceId = observations.latestForListing(listing.id)?.evidenceId;
      return evidenceId === undefined ? [] : [evidenceId];
    });
  }
}

/** Keeps non-empty strings in first-seen order. */
function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** Contract projection of the observation-trend engine result. */
function mergeObservationTrend(result: ObservationTrendResult): ObservationTrend {
  return {
    status: result.status,
    observationPoints: result.observationPoints,
    ...(result.reviewVelocity === undefined
      ? {}
      : { reviewVelocity: toObservationMetric(result.reviewVelocity) }),
    ...(result.reviewGrowthRate === undefined
      ? {}
      : { reviewGrowthRate: toObservationMetric(result.reviewGrowthRate) }),
    warnings: [...result.warnings],
    evidenceIds: [...result.evidenceIds],
  };
}

function toObservationMetric(metric: ObservationTrendMetric): ProductMetric {
  return {
    value: metric.value,
    confidence: metric.confidence,
    evidenceIds: [...metric.evidenceIds],
    method: metric.method,
  };
}

/** Contract projection of a market metric; provenance travels with the value. */
function toProductMetric(metric: MetricValue): ProductMetric {
  return {
    value: metric.value,
    unit: metric.unit,
    confidence: metric.confidence,
    evidenceIds: [...metric.evidenceIds],
    ...(metric.methodology === undefined ? {} : { method: metric.methodology }),
  };
}

function toProductSeasonality(seasonality: SeasonalityResult): ProductSeasonality {
  return {
    monthlyIndex: seasonality.monthlyIndex.map((month) => ({
      month: month.month,
      average: month.average,
      index: month.index,
      sampleCount: month.sampleCount,
    })),
    peakMonth: seasonality.peakMonth,
    troughMonth: seasonality.troughMonth,
    ...(seasonality.amplitude === undefined ? {} : { amplitude: seasonality.amplitude }),
    sampleSize: seasonality.sampleSize,
    monthsObserved: seasonality.monthsObserved,
    methodology: seasonality.methodology,
    confidence: seasonality.confidence,
    evidenceIds: [...seasonality.evidenceIds],
  };
}

/** Evidence referenced by every metric the engine actually produced. */
function collectMetricEvidence(metrics: MarketMetrics): string[] {
  return [
    ...(metrics.searchDemand?.evidenceIds ?? []),
    ...(metrics.listingCount?.evidenceIds ?? []),
    ...(metrics.reviewCount?.evidenceIds ?? []),
    ...(metrics.growthRate?.evidenceIds ?? []),
    ...(metrics.medianPrice?.evidenceIds ?? []),
    ...(metrics.priceDistribution?.evidenceIds ?? []),
    ...(metrics.seasonality?.evidenceIds ?? []),
  ];
}

/** Keeps the first record for each listing id, dropping unresolved links. */
function uniqueListings(values: readonly (ListingRecord | undefined)[]): ListingRecord[] {
  const seen = new Set<string>();
  const listings: ListingRecord[] = [];
  for (const value of values) {
    if (value === undefined || seen.has(value.id)) {
      continue;
    }
    seen.add(value.id);
    listings.push(value);
  }
  return listings;
}

/** Confirmed link origin, with inherited links taking precedence. */
function competitorSource(
  links: readonly ProductCompetitorLinkRecord[],
): ProductCompetitionAnalysis['competitorSource'] {
  if (links.some((link) => link.origin === 'inherited')) {
    return 'inherited';
  }
  if (links.some((link) => link.origin === 'manual')) {
    return 'manual';
  }
  if (links.some((link) => link.origin === 'derived' || link.origin === 'promoted')) {
    return 'derived';
  }
  return 'none';
}

/**
 * Contract projection of the competition price distribution. The engine reports
 * no confidence of its own for the distribution, so the analysis confidence is
 * carried alongside the evidence that produced it.
 */
function toProductPriceDistribution(
  result: CompetitionResult,
): ProductPriceDistribution | undefined {
  const distribution = result.priceDistribution;
  const { count, currency, min, max, median, p25, p75 } = distribution;
  if (
    count === 0 ||
    currency === undefined ||
    min === undefined ||
    max === undefined ||
    median === undefined ||
    p25 === undefined ||
    p75 === undefined
  ) {
    return undefined;
  }
  return {
    currency,
    sampleSize: count,
    min,
    max,
    median,
    p25,
    p75,
    confidence: result.confidence,
    evidenceIds: [...result.evidenceIds],
  };
}

/** Keeps persisted evidence ids only: trims, drops empties and dedupes. */
function uniqueEvidenceIds(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of values) {
    const id = value?.trim();
    if (id === undefined || id.length === 0 || seen.has(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}
