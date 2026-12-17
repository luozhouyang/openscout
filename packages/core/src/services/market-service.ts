import type {
  CompetitionAnalysis,
  CustomerAnalysis,
  CustomerAnalysisSegment,
  Keyword,
  Market,
  MarketOverview,
  MarketWarning,
  TrendObservation,
} from '@openscout/contracts';
import {
  analyzeCustomerSegmentsDetailed,
  extractReviewThemes,
  normalizeCountry,
} from '@openscout/intelligence';
import { AppError } from '@openscout/shared';

import { MARKET_DEFINITIONS } from '../market/market-matching.ts';
import type { MarketDefinition } from '../market/market-matching.ts';
import { marketMatchesListing, resolveMarketDefinition } from '../market/market-matching.ts';
import { marketScope, metricDefinitionsFor } from './analysis-scope.ts';

export interface MarketOverviewInput {
  marketId: string;
}

export interface MarketTrendsInput {
  marketId: string;
  keywordIds?: readonly string[] | undefined;
  limit?: number | undefined;
}

export interface MarketCompetitionInput {
  marketId: string;
  nicheId?: string | undefined;
}

export interface MarketCustomerInput {
  marketId: string;
  nicheId?: string | undefined;
}

export interface MarketServiceHandlers {
  getOverview: (input: MarketOverviewInput) => Promise<MarketOverview>;
  getTrends: (input: MarketTrendsInput) => Promise<TrendObservation[]>;
  getCompetition: (input: MarketCompetitionInput) => Promise<CompetitionAnalysis>;
  getCustomer: (input: MarketCustomerInput) => Promise<CustomerAnalysis>;
}

export interface MarketListing {
  id: string;
  price?: number | undefined;
  currency?: string | undefined;
  sellerId?: string | undefined;
  marketId?: string | undefined;
  platformId?: string | undefined;
}

export interface MarketListingSource {
  list: () => MarketListing[];
}

/** The narrow review surface customer analysis needs. */
export interface MarketReview {
  id: string;
  rating: number;
  content: string;
  country?: string | undefined;
  evidenceId?: string | undefined;
}

export interface MarketReviewSource {
  count: () => number;
  listAll: (limit?: number) => MarketReview[];
}

/** The narrow keyword/trend surface the market panels need. */
export interface MarketKeywordSource {
  countKeywords: (marketId?: string) => number;
  listKeywords: (marketId?: string) => Keyword[];
  listTrends: (query: {
    keywordIds?: readonly string[] | undefined;
    limit?: number | undefined;
  }) => TrendObservation[];
}

export interface MarketDependencies {
  listings: MarketListingSource;
  /** Optional so older callers still get an honest empty panel. */
  reviews?: MarketReviewSource | undefined;
  keywords?: MarketKeywordSource | undefined;
}

/** Reviews read for one customer analysis; bounded so IPC stays responsive. */
const CUSTOMER_REVIEW_LIMIT = 500;

const LOCAL_CORPUS_WARNING =
  'Listing and seller counts come from listings persisted in the local database, not platform-wide totals.';

/** Resolves against the documented country/currency map; `undefined` when unknown. */
function tryResolveMarket(marketId: string): Market | undefined {
  const definition = resolveMarketDefinition(marketId);
  if (definition === undefined) {
    return undefined;
  }
  return {
    id: definition.id,
    countryCode: definition.countryCode,
    name: definition.name,
    currency: definition.currency,
    ...(definition.language === undefined ? {} : { language: definition.language }),
  };
}

/** Resolves a documented market id, or throws `INVALID_INPUT` when unknown. */
export function resolveMarket(marketId: string): Market {
  const market = tryResolveMarket(marketId);
  if (market === undefined) {
    throw new AppError('INVALID_INPUT', `unsupported market: ${marketId}`, {
      context: { reason: 'unsupported_market', marketId },
    });
  }
  return market;
}

function usablePrice(listing: MarketListing): number | undefined {
  const price = listing.price;
  return price !== undefined && Number.isFinite(price) && price >= 0 ? price : undefined;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

interface MarketCorpus {
  listings: MarketListing[];
  prices: number[];
  sellerIds: Set<string>;
  listingsWithoutSeller: number;
  listingsWithoutPrice: number;
  legacyFallbackCount: number;
}

function collectCorpus(all: MarketListing[], market: Market): MarketCorpus {
  let legacyFallbackCount = 0;
  const listings = all.filter((listing) => {
    const match = marketMatchesListing(listing, market);
    if (match === 'legacy') {
      legacyFallbackCount += 1;
    }
    return match !== 'other';
  });
  const prices: number[] = [];
  const sellerIds = new Set<string>();
  let listingsWithoutSeller = 0;
  for (const listing of listings) {
    const sellerId = listing.sellerId?.trim();
    if (sellerId === undefined || sellerId.length === 0) {
      listingsWithoutSeller += 1;
    } else {
      sellerIds.add(sellerId);
    }
    const price = usablePrice(listing);
    if (price !== undefined) {
      prices.push(price);
    }
  }
  const listingsWithoutPrice = listings.length - prices.length;
  return {
    listings,
    prices,
    sellerIds,
    listingsWithoutSeller,
    listingsWithoutPrice,
    legacyFallbackCount,
  };
}

function averagePrice(prices: number[]): number | undefined {
  if (prices.length === 0) {
    return undefined;
  }
  return roundMoney(prices.reduce((sum, price) => sum + price, 0) / prices.length);
}

function priceRange(prices: number[]): { minimum: number; maximum: number } | undefined {
  if (prices.length === 0) {
    return undefined;
  }
  let minimum = Number.POSITIVE_INFINITY;
  let maximum = Number.NEGATIVE_INFINITY;
  for (const price of prices) {
    minimum = Math.min(minimum, price);
    maximum = Math.max(maximum, price);
  }
  return { minimum, maximum };
}

/**
 * Listing-share Herfindahl-Hirschman index on the 0–10,000 scale, normalized
 * to the contract's 0–1 confidence range and capped at 1.
 */
function listingShareConcentration(counts: number[]): number {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total === 0) {
    return 0;
  }
  const hhi = counts.reduce((sum, count) => {
    const share = count / total;
    return sum + share * share;
  }, 0);
  return Math.min(1, (hhi * 10_000) / 10_000);
}

/**
 * Counts keywords tagged with the resolved market. The ISO country code is
 * tried as a fallback so the `UK` alias still finds keywords tagged `GB`.
 */
function countMarketKeywords(source: MarketKeywordSource | undefined, market: Market): number {
  if (source === undefined) {
    return 0;
  }
  const byId = source.countKeywords(market.id);
  if (byId > 0 || market.countryCode === market.id) {
    return byId;
  }
  return source.countKeywords(market.countryCode);
}

/**
 * Keywords tagged with the resolved market. The ISO country code is tried as
 * a fallback so the `UK` alias still finds keywords tagged `GB`, mirroring the
 * overview's keyword count.
 */
function listMarketKeywords(source: MarketKeywordSource | undefined, market: Market): Keyword[] {
  if (source === undefined) {
    return [];
  }
  const byId = source.listKeywords(market.id);
  if (byId.length > 0 || market.countryCode === market.id) {
    return byId;
  }
  return source.listKeywords(market.countryCode);
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (value.length === 0 || seen.has(value)) {
      continue;
    }
    seen.add(value);
    result.push(value);
  }
  return result;
}

function toCustomerAnalysisSegment(segment: { name: string }): CustomerAnalysisSegment {
  // `share` is deliberately omitted: segment confidence is not a population
  // share, and no demographic attribute is inferred.
  return { name: segment.name };
}

/** Deduplicates market warnings by their stable code. */
function uniqueWarnings(warnings: readonly MarketWarning[]): MarketWarning[] {
  const seen = new Set<string>();
  const result: MarketWarning[] = [];
  for (const warning of warnings) {
    if (seen.has(warning.code)) {
      continue;
    }
    seen.add(warning.code);
    result.push(warning);
  }
  return result;
}

const REVIEWER_DISTRIBUTION_WARNING: MarketWarning = {
  code: 'customer.reviewerDistribution',
  message:
    'Country distribution describes reviewers who left persisted reviews, not all buyers of the market.',
};

function emptyCustomerAnalysis(warnings: MarketWarning[]): CustomerAnalysis {
  return {
    segments: [],
    painPoints: [],
    motivations: [],
    countryDistribution: [],
    confidence: 0,
    warnings: uniqueWarnings([...warnings, REVIEWER_DISTRIBUTION_WARNING]),
  };
}

function buildMarketService(dependencies: MarketDependencies): MarketServiceHandlers {
  return {
    getOverview: async (input) => {
      const market = resolveMarket(input.marketId);
      const corpus = collectCorpus(dependencies.listings.list(), market);
      const available = corpus.listings.length > 0;
      const warnings: MarketWarning[] = [];

      if (!available) {
        warnings.push({
          code: 'overview.noListings',
          message: `No persisted ${market.currency} listings for ${market.name}; the overview is unavailable.`,
          params: { currency: market.currency, market: market.name },
        });
      }
      warnings.push({ code: 'localCorpus', message: LOCAL_CORPUS_WARNING });
      if (corpus.legacyFallbackCount > 0) {
        warnings.push({
          code: 'overview.legacyCurrencyFallback',
          message: `${corpus.legacyFallbackCount} listing(s) have no market id and were matched by currency fallback.`,
          params: { count: corpus.legacyFallbackCount },
        });
      }
      if (corpus.listingsWithoutPrice > 0) {
        warnings.push({
          code: 'overview.listingsWithoutPrice',
          message: `${corpus.listingsWithoutPrice} listing(s) have no usable price and are excluded from averagePrice.`,
          params: { count: corpus.listingsWithoutPrice },
        });
      }
      if (corpus.listingsWithoutSeller > 0) {
        warnings.push({
          code: 'overview.listingsWithoutSeller',
          message: `${corpus.listingsWithoutSeller} listing(s) have no seller id and are excluded from sellerCount.`,
          params: { count: corpus.listingsWithoutSeller },
        });
      }
      const keywordCount = countMarketKeywords(dependencies.keywords, market);
      if (dependencies.keywords === undefined) {
        warnings.push({
          code: 'keywordsNotWired',
          message: 'Keyword storage is not wired; keywordCount is 0.',
        });
      } else if (keywordCount === 0) {
        const totalKeywords = dependencies.keywords.countKeywords();
        warnings.push(
          totalKeywords === 0
            ? {
                code: 'keywordsMissing',
                message: 'No keywords are persisted; keywordCount is 0.',
              }
            : {
                code: 'keywordsUntagged',
                message: `${totalKeywords} keyword(s) are persisted but none are tagged with market ${market.id}; keywordCount counts only market-tagged keywords.`,
                params: { total: totalKeywords, marketId: market.id },
              },
        );
      } else {
        warnings.push({
          code: 'keywordCountSemantics',
          message:
            'keywordCount counts persisted keywords tagged with the market, not search-volume observations.',
        });
      }
      warnings.push({
        code: 'overview.confidenceIsPriceCoverage',
        message:
          'confidence is the share of persisted listings with a usable price, not a market-level certainty estimate.',
      });

      const mean = averagePrice(corpus.prices);
      const scope = marketScope(market.id);
      const overview: MarketOverview = {
        market,
        available,
        listingCount: corpus.listings.length,
        sellerCount: corpus.sellerIds.size,
        keywordCount,
        ...(mean === undefined ? {} : { averagePrice: mean }),
        confidence:
          corpus.listings.length === 0 ? 0 : corpus.prices.length / corpus.listings.length,
        warnings,
        scope,
        metricDefinitions: metricDefinitionsFor(scope),
      };
      return overview;
    },
    getTrends: async (input) => {
      // Trend points are persisted observations scoped to the selected
      // market's tagged keywords. Without a keyword repository, without
      // keywords tagged for the market, or with an unknown market, the honest
      // answer is an empty panel: values are never defaulted and another
      // market's observations are never substituted.
      const source = dependencies.keywords;
      if (source === undefined) {
        return [];
      }
      const market = tryResolveMarket(input.marketId);
      if (market === undefined) {
        return [];
      }

      const marketKeywordIds = uniqueStrings(
        listMarketKeywords(source, market).map((keyword) => keyword.id),
      );
      // An explicit filter may only narrow the market's own keywords. Ids from
      // another market are ignored; if the intersection is empty the panel is
      // empty too, rather than widening to unrelated market keywords.
      let keywordIds = marketKeywordIds;
      if (input.keywordIds !== undefined) {
        const allowed = new Set(marketKeywordIds);
        keywordIds = uniqueStrings(input.keywordIds).filter((id) => allowed.has(id));
      }
      if (keywordIds.length === 0) {
        return [];
      }

      return source.listTrends({
        keywordIds,
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      });
    },
    getCompetition: async (input) => {
      const market = resolveMarket(input.marketId);
      const corpus = collectCorpus(dependencies.listings.list(), market);
      const warnings: MarketWarning[] = [];

      const sellerCounts = new Map<string, number>();
      let listingsWithSeller = 0;
      for (const listing of corpus.listings) {
        const sellerId = listing.sellerId?.trim();
        if (sellerId === undefined || sellerId.length === 0) {
          continue;
        }
        listingsWithSeller += 1;
        sellerCounts.set(sellerId, (sellerCounts.get(sellerId) ?? 0) + 1);
      }

      if (corpus.listings.length === 0) {
        warnings.push({
          code: 'competition.noListings',
          message: `No persisted ${market.currency} listings for ${market.name}; competition is unavailable.`,
          params: { currency: market.currency, market: market.name },
        });
      }
      if (corpus.legacyFallbackCount > 0) {
        warnings.push({
          code: 'competition.legacyCurrencyFallback',
          message: `${corpus.legacyFallbackCount} listing(s) have no market id and were matched by currency fallback.`,
          params: { count: corpus.legacyFallbackCount },
        });
      }
      if (corpus.listingsWithoutSeller > 0) {
        warnings.push({
          code: 'competition.listingsWithoutSeller',
          message: `${corpus.listingsWithoutSeller} listing(s) have no seller id and are excluded from competitorCount and sellerConcentration.`,
          params: { count: corpus.listingsWithoutSeller },
        });
      }
      if (input.nicheId !== undefined) {
        warnings.push({
          code: 'competition.nicheNotStored',
          message:
            'nicheId is not stored on listings; the analysis covers all persisted listings for the market.',
        });
      }
      warnings.push({
        code: 'competition.concentrationIsShare',
        message:
          'sellerConcentration is the listing-share HHI (0–1), not sales share or revenue share.',
      });
      warnings.push({ code: 'localCorpus', message: LOCAL_CORPUS_WARNING });

      const mean = averagePrice(corpus.prices);
      const range = priceRange(corpus.prices);
      const scope = marketScope(market.id);
      const competition: CompetitionAnalysis = {
        competitorCount: sellerCounts.size,
        sellerConcentration: listingShareConcentration([...sellerCounts.values()]),
        ...(mean === undefined ? {} : { averagePrice: mean }),
        ...(range === undefined ? {} : { priceRange: range }),
        confidence: corpus.listings.length === 0 ? 0 : listingsWithSeller / corpus.listings.length,
        warnings,
        scope,
        metricDefinitions: metricDefinitionsFor(scope),
      };
      return competition;
    },
    getCustomer: async (input) => {
      const market = resolveMarket(input.marketId);
      const warnings: MarketWarning[] = [];
      const reviews = dependencies.reviews;

      if (reviews === undefined) {
        return emptyCustomerAnalysis([
          {
            code: 'customer.reviewsNotWired',
            message: 'Review storage is not wired; review-backed customer analysis is unavailable.',
          },
        ]);
      }

      const total = reviews.count();
      if (total === 0) {
        return emptyCustomerAnalysis([
          {
            code: 'customer.noReviews',
            message:
              'No persisted reviews are available; customer segments, pain points and motivations stay empty.',
          },
        ]);
      }

      warnings.push({
        code: 'customer.reviewsNotMarketScoped',
        message: `Reviews are not market-scoped; the analysis covers all persisted reviews, not only ${market.name}.`,
        params: { market: market.name },
      });

      const sample = reviews.listAll(CUSTOMER_REVIEW_LIMIT);
      if (sample.length === 0) {
        return emptyCustomerAnalysis([
          {
            code: 'customer.emptySample',
            message:
              'Review storage reported reviews but returned none; customer analysis is unavailable.',
          },
        ]);
      }
      if (sample.length < total) {
        warnings.push({
          code: 'customer.sampleTruncated',
          message: `Customer analysis used the ${sample.length} newest of ${total} persisted reviews.`,
          params: { used: sample.length, total },
        });
      }

      const grounded = sample.filter(
        (review): review is MarketReview & { evidenceId: string } =>
          (review.evidenceId ?? '').trim().length > 0,
      );
      if (grounded.length < sample.length) {
        warnings.push({
          code: 'customer.reviewsWithoutEvidence',
          message: `${sample.length - grounded.length} review(s) carry no evidence id and cannot ground a theme.`,
          params: { count: sample.length - grounded.length },
        });
      }

      const countryGroups = new Map<
        string,
        { country: string; count: number; evidenceIds: string[] }
      >();
      for (const review of sample) {
        const country = normalizeCountry(review.country);
        if (country === undefined) {
          continue;
        }
        const existing = countryGroups.get(country);
        const evidenceId = review.evidenceId?.trim();
        if (existing === undefined) {
          countryGroups.set(country, {
            country,
            count: 1,
            evidenceIds: evidenceId === undefined || evidenceId.length === 0 ? [] : [evidenceId],
          });
        } else {
          existing.count += 1;
          if (
            evidenceId !== undefined &&
            evidenceId.length > 0 &&
            !existing.evidenceIds.includes(evidenceId)
          ) {
            existing.evidenceIds.push(evidenceId);
          }
        }
      }
      const countryDistribution = [...countryGroups.values()].sort(
        (left, right) => right.count - left.count || left.country.localeCompare(right.country),
      );
      if (countryDistribution.length === 0) {
        warnings.push({
          code: 'customer.countryDistributionUnavailable',
          message:
            'Reviews are persisted but none carry a normalizable country field; country distribution stays unavailable.',
        });
      }
      warnings.push(REVIEWER_DISTRIBUTION_WARNING);

      const themes = extractReviewThemes(
        grounded.map((review) => ({
          content: review.content,
          rating: review.rating,
          evidenceId: review.evidenceId,
        })),
      );

      if (themes.length === 0 && grounded.length > 0) {
        warnings.push({
          code: 'customer.noThemes',
          message:
            'No repeated, evidence-backed review themes were found; customer segments stay empty.',
        });
      }

      const analysis = analyzeCustomerSegmentsDetailed({
        countrySignals: countryDistribution,
        reviewThemes: themes,
        keywordSignals: [],
        evidenceIds: uniqueStrings(grounded.map((review) => review.evidenceId ?? '')),
      });
      warnings.push(
        ...analysis.warnings.map((warning) => ({
          code: `analysis.${warning.code}`,
          message: warning.message,
        })),
      );

      if (input.nicheId !== undefined) {
        warnings.push({
          code: 'customer.nicheNotStored',
          message:
            'nicheId is not stored on reviews; the analysis covers all persisted reviews for the market.',
        });
      }

      const painPoints = uniqueStrings(analysis.segments.flatMap((segment) => segment.painPoints));
      const motivations = uniqueStrings(
        analysis.segments.flatMap((segment) => segment.purchaseMotivations),
      );
      const confidence = analysis.segments.reduce(
        (maximum, segment) => Math.max(maximum, segment.confidence),
        0,
      );

      return {
        segments: analysis.segments.map(toCustomerAnalysisSegment),
        painPoints,
        motivations,
        countryDistribution,
        confidence,
        warnings: uniqueWarnings(warnings),
      } satisfies CustomerAnalysis;
    },
  };
}

export class MarketService {
  readonly getOverview: MarketServiceHandlers['getOverview'];
  readonly getTrends: MarketServiceHandlers['getTrends'];
  readonly getCompetition: MarketServiceHandlers['getCompetition'];
  readonly getCustomer: MarketServiceHandlers['getCustomer'];
  constructor(dependencies: MarketDependencies) {
    const impl = buildMarketService(dependencies);
    this.getOverview = impl.getOverview;
    this.getTrends = impl.getTrends;
    this.getCompetition = impl.getCompetition;
    this.getCustomer = impl.getCustomer;
  }
}
