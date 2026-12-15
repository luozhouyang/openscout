/**
 * Market validation engine (spec §11.3): "how well does it sell?".
 *
 * Every metric is derived independently from the observations that support it.
 * When a source is absent the metric is omitted and a warning explains why;
 * complete listing data never improves the credibility of sales estimates.
 *
 * Keyword observations are scoped to the declared period. Search demand needs
 * an identified keyword per observation, growth uses a stable panel of
 * keywords observed at both period endpoints, and seasonality refuses mixed
 * value kinds or source types.
 */

import {
  buildMetricValue,
  clamp01,
  confidenceForSample,
  dedupeIds,
  median,
  quantile,
  type MetricValue,
} from './metrics.ts';
import {
  computeSeasonality,
  MIN_SEASONALITY_MONTHS,
  seasonalityFailureReason,
  type SeasonalityObservation,
  type SeasonalityResult,
} from './seasonality.ts';

export type { MetricValue } from './metrics.ts';
export type { MonthSeasonality, SeasonalityObservation, SeasonalityResult } from './seasonality.ts';

export interface MarketListingObservation {
  reviewCount?: number;

  price?: number;

  evidenceIds?: string[];
}

export interface KeywordObservationInput {
  keywordId?: string;

  observedAt: string;

  searchVolume?: number;

  trendIndex?: number;

  sourceType?: string;

  sourceId?: string;

  evidenceIds?: string[];
}

export interface SalesEstimateInput {
  /** Estimated units sold during the period. */
  unitsSold?: number;

  /** Estimated revenue during the period, in `currency`. */
  revenue?: number;

  /** Required before an estimate is reported; free text describing the model. */
  methodology?: string;

  confidence?: number;

  sourceType?: string;

  evidenceIds?: string[];
}

export interface MarketValidationInput {
  nicheId: string;

  market: string;

  period: {
    start: string;
    end: string;
  };

  listings: MarketListingObservation[];

  keywordObservations: KeywordObservationInput[];

  salesEstimates: SalesEstimateInput[];

  evidenceIds: string[];

  /** ISO 4217 code; absent means monetary units stay generic and warn. */
  currency?: string;
}

export interface PriceDistribution {
  currency: string;

  sampleSize: number;

  min: number;

  max: number;

  median: number;

  p25: number;

  p75: number;

  sourceType: string;

  methodology: string;

  confidence: number;

  evidenceIds: string[];
}

/** `insufficient_data` means no metric could be computed at all. */
export type MarketDataStatus = 'ok' | 'partial' | 'insufficient_data';

export interface MarketMetrics {
  nicheId: string;

  market: string;

  period: {
    start: string;
    end: string;
  };

  searchDemand?: MetricValue;

  listingCount?: MetricValue;

  estimatedSales?: MetricValue;

  estimatedRevenue?: MetricValue;

  growthRate?: MetricValue;

  seasonality?: SeasonalityResult;

  confidence: number;

  // Extensions required to compute and explain the spec §11.3 metrics.
  reviewCount?: MetricValue;

  priceDistribution?: PriceDistribution;

  medianPrice?: MetricValue;

  status: MarketDataStatus;

  warnings: string[];
}

/** Overall confidence never reaches certainty from a single source family. */
const MAX_OVERALL_CONFIDENCE = 0.95;

/** Estimates are allowed a little more confidence than raw observations. */
const MAX_ESTIMATE_CONFIDENCE = 0.95;

type ValueKind = 'searchVolume' | 'trendIndex';

interface PeriodScope {
  observations: KeywordObservationInput[];
  excluded: number;
  unparseable: number;
  valid: boolean;
}

interface GrowthPoint {
  kind: ValueKind;
  value: number;
  evidenceIds: string[];
}

interface GrowthSeries {
  points: Map<number, GrowthPoint>;
  kinds: Set<ValueKind>;
  sourceIds: Set<string>;
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

function sourceTypeOf(observations: readonly { sourceType?: string }[]): string {
  const types = dedupeIds(
    observations.flatMap((observation) =>
      observation.sourceType === undefined ? [] : [observation.sourceType],
    ),
  );

  return types.length === 1 ? (types[0] ?? 'estimated') : 'estimated';
}

function filterToPeriod(
  observations: readonly KeywordObservationInput[],
  period: { start: string; end: string },
): PeriodScope {
  const start = Date.parse(period.start);
  const end = Date.parse(period.end);
  const valid = Number.isFinite(start) && Number.isFinite(end) && start <= end;

  let excluded = 0;
  let unparseable = 0;
  const scoped: KeywordObservationInput[] = [];

  for (const observation of observations) {
    const observedAt = Date.parse(observation.observedAt);
    if (!Number.isFinite(observedAt)) {
      unparseable += 1;
      continue;
    }

    if (valid && (observedAt < start || observedAt > end)) {
      excluded += 1;
      continue;
    }

    scoped.push(observation);
  }

  return { observations: scoped, excluded, unparseable, valid };
}

function latestSearchVolumeByKeyword(observations: readonly KeywordObservationInput[]): {
  latest: Map<string, number>;
  ignoredWithoutKeywordId: number;
} {
  const latest = new Map<string, { value: number; observedAt: number }>();
  let ignoredWithoutKeywordId = 0;

  for (const observation of observations) {
    if (
      observation.searchVolume === undefined ||
      !Number.isFinite(observation.searchVolume) ||
      observation.searchVolume < 0
    ) {
      continue;
    }

    const keywordId = observation.keywordId?.trim();
    if (keywordId === undefined || keywordId.length === 0) {
      // Snapshots without an identity cannot be told apart, so summing them
      // would fabricate "one keyword per observation".
      ignoredWithoutKeywordId += 1;
      continue;
    }

    const observedAt = Date.parse(observation.observedAt);
    const current = latest.get(keywordId);

    if (
      current === undefined ||
      !Number.isFinite(current.observedAt) ||
      observedAt > current.observedAt
    ) {
      latest.set(keywordId, { value: observation.searchVolume, observedAt });
    }
  }

  const result = new Map<string, number>();
  for (const [keywordId, entry] of latest) {
    result.set(keywordId, entry.value);
  }
  return { latest: result, ignoredWithoutKeywordId };
}

function observationKindValue(
  observation: KeywordObservationInput,
): { kind: ValueKind; value: number } | undefined {
  if (
    observation.searchVolume !== undefined &&
    Number.isFinite(observation.searchVolume) &&
    observation.searchVolume >= 0
  ) {
    return { kind: 'searchVolume', value: observation.searchVolume };
  }
  if (
    observation.trendIndex !== undefined &&
    Number.isFinite(observation.trendIndex) &&
    observation.trendIndex >= 0
  ) {
    return { kind: 'trendIndex', value: observation.trendIndex };
  }
  return undefined;
}

function buildGrowthSeries(
  observations: readonly KeywordObservationInput[],
): Map<string, GrowthSeries> {
  const series = new Map<string, GrowthSeries>();

  for (const observation of observations) {
    const keywordId = observation.keywordId?.trim();
    if (keywordId === undefined || keywordId.length === 0) {
      continue;
    }

    const kindValue = observationKindValue(observation);
    if (kindValue === undefined) {
      continue;
    }

    const timestamp = Date.parse(observation.observedAt);
    if (!Number.isFinite(timestamp)) {
      continue;
    }

    let entry = series.get(keywordId);
    if (entry === undefined) {
      entry = { points: new Map(), kinds: new Set(), sourceIds: new Set() };
      series.set(keywordId, entry);
    }

    entry.points.set(timestamp, {
      kind: kindValue.kind,
      value: kindValue.value,
      evidenceIds: observation.evidenceIds ?? [],
    });
    entry.kinds.add(kindValue.kind);
    if (observation.sourceId !== undefined) {
      entry.sourceIds.add(observation.sourceId);
    }
  }

  return series;
}

function estimateSources(estimates: readonly SalesEstimateInput[]): string {
  const methods = dedupeIds(
    estimates.flatMap((estimate) =>
      estimate.methodology === undefined ? [] : [estimate.methodology.trim()],
    ),
  );
  return methods.join('; ');
}

function buildSalesMetric(
  candidates: readonly SalesEstimateInput[],
  input: {
    read: (estimate: SalesEstimateInput) => number | undefined;
    unit: string;
  },
): MetricValue | undefined {
  const usable: { value: number; estimate: SalesEstimateInput }[] = [];
  for (const estimate of candidates) {
    const value = input.read(estimate);
    if (value !== undefined && Number.isFinite(value) && value >= 0) {
      usable.push({ value, estimate });
    }
  }

  if (usable.length === 0) {
    return undefined;
  }

  const values = usable.map((entry) => entry.value);
  const value = median(values);
  if (value === undefined) {
    return undefined;
  }

  const confidences = usable.map((entry) => clamp01(entry.estimate.confidence ?? 0.5));
  const confidence = Math.min(MAX_ESTIMATE_CONFIDENCE, ...confidences);
  const methodology = `median of ${usable.length} estimate${usable.length === 1 ? '' : 's'}; ${estimateSources(usable.map((entry) => entry.estimate))}`;

  return buildMetricValue({
    value,
    unit: input.unit,
    sourceType: sourceTypeOf(usable.map((entry) => entry.estimate)),
    methodology,
    confidence,
    evidenceIds: usable.flatMap((entry) => entry.estimate.evidenceIds ?? []),
  });
}

export function validateMarket(input: MarketValidationInput): MarketMetrics {
  const warnings: string[] = [];
  const currency = input.currency?.trim();
  const knownCurrency = currency !== undefined && currency.length > 0;
  const monetaryUnit = knownCurrency ? currency : 'currency';

  const metrics: Partial<
    Omit<MarketMetrics, 'nicheId' | 'market' | 'period' | 'confidence' | 'status' | 'warnings'>
  > = {};

  // --- Period scoping: metrics describe the declared window only. -----------
  const scope = filterToPeriod(input.keywordObservations, input.period);
  if (scope.excluded > 0) {
    warnings.push(`excluded ${scope.excluded} observations outside declared period`);
  }
  if (scope.unparseable > 0) {
    warnings.push(
      `ignored ${scope.unparseable} observation${plural(scope.unparseable, '')} with an unparseable observedAt`,
    );
  }
  if (!scope.valid) {
    warnings.push('invalid period bounds: keyword observations were not filtered');
  }
  const keywordObservations = scope.observations;

  const observationEvidence = keywordObservations.flatMap(
    (observation) => observation.evidenceIds ?? [],
  );

  // --- Search demand: latest volume for identified keywords, summed. --------
  const demand = latestSearchVolumeByKeyword(keywordObservations);
  if (demand.ignoredWithoutKeywordId > 0) {
    warnings.push(
      `search demand ignored ${demand.ignoredWithoutKeywordId} observation${plural(demand.ignoredWithoutKeywordId, '')} without keywordId`,
    );
  }
  if (demand.latest.size === 0) {
    warnings.push('search demand unavailable: no keyword search volume observations');
  } else {
    const total = [...demand.latest.values()].reduce((sum, value) => sum + value, 0);
    metrics.searchDemand = buildMetricValue({
      value: total,
      unit: 'searches',
      sourceType: sourceTypeOf(keywordObservations),
      methodology: `latest search volume per keyword summed across ${demand.latest.size} keyword${plural(demand.latest.size, '')}`,
      confidence: confidenceForSample(demand.latest.size, 3),
      evidenceIds: observationEvidence,
    });
  }

  // --- Growth: stable keyword panel observed at both endpoints. -------------
  const growthSeries = buildGrowthSeries(keywordObservations);
  const seriesWithPoints = [...growthSeries.values()].filter((series) => series.points.size > 0);
  const allKinds = new Set<ValueKind>();
  const allSourceIds = new Set<string>();
  for (const series of seriesWithPoints) {
    for (const kind of series.kinds) {
      allKinds.add(kind);
    }
    for (const sourceId of series.sourceIds) {
      allSourceIds.add(sourceId);
    }
  }

  if (allKinds.size > 1) {
    warnings.push('growth rate omitted: mixed value kinds (searchVolume vs trendIndex)');
  } else if (allSourceIds.size > 1) {
    warnings.push('growth rate omitted: mixed sources');
  } else {
    const timestamps = seriesWithPoints.flatMap((series) => [...series.points.keys()]);
    if (timestamps.length === 0) {
      warnings.push('growth rate unavailable: no observations with a usable value');
    } else {
      const start = Math.min(...timestamps);
      const end = Math.max(...timestamps);

      if (start === end) {
        warnings.push('growth rate unavailable: fewer than two observation time points');
      } else {
        const rates: number[] = [];
        const rateEvidence: string[] = [];
        let zeroBaseline = 0;

        for (const series of seriesWithPoints) {
          const first = series.points.get(start);
          const last = series.points.get(end);
          if (first === undefined || last === undefined) {
            // Keyword absent from an endpoint: including it would let panel
            // coverage masquerade as growth.
            continue;
          }
          if (first.value === 0) {
            zeroBaseline += 1;
            continue;
          }

          rates.push((last.value - first.value) / Math.abs(first.value));
          for (const point of series.points.values()) {
            rateEvidence.push(...point.evidenceIds);
          }
        }

        if (zeroBaseline > 0) {
          warnings.push(
            `growth rate excluded ${zeroBaseline} keyword${plural(zeroBaseline, '')} with zero baseline`,
          );
        }

        const medianRate = median(rates);
        if (medianRate === undefined) {
          warnings.push(
            zeroBaseline > 0
              ? 'growth rate unavailable: all matched keywords had a zero baseline'
              : 'growth rate unavailable: no keyword observed at both period endpoints',
          );
        } else {
          const coverage = rates.length / seriesWithPoints.length;
          const kind = [...allKinds][0] ?? 'trendIndex';
          metrics.growthRate = buildMetricValue({
            value: medianRate,
            unit: 'ratio',
            sourceType: sourceTypeOf(keywordObservations),
            methodology: `median first-to-last relative change across ${rates.length} keyword${plural(rates.length, '')} observed at both period endpoints (coverage ${rates.length}/${seriesWithPoints.length} keywords, ${kind})`,
            confidence: clamp01(confidenceForSample(rates.length, 4) * (0.5 + 0.5 * coverage)),
            evidenceIds: rateEvidence,
          });
        }
      }
    }
  }

  // --- Seasonality: needs a full year of one consistent series. -------------
  let negativeSeasonality = 0;
  const seasonalityObservations: SeasonalityObservation[] = [];
  const seasonalitySourceIds = new Set<string>();

  for (const observation of keywordObservations) {
    const volume = observation.searchVolume;
    const trend = observation.trendIndex;
    let kind: ValueKind | undefined;
    let value: number | undefined;

    if (volume !== undefined) {
      if (Number.isFinite(volume) && volume >= 0) {
        kind = 'searchVolume';
        value = volume;
      } else if (Number.isFinite(volume) && volume < 0) {
        negativeSeasonality += 1;
        continue;
      }
    } else if (trend !== undefined) {
      if (Number.isFinite(trend) && trend >= 0) {
        kind = 'trendIndex';
        value = trend;
      } else if (Number.isFinite(trend) && trend < 0) {
        negativeSeasonality += 1;
        continue;
      }
    }

    if (kind === undefined || value === undefined) {
      continue;
    }

    seasonalityObservations.push({
      observedAt: observation.observedAt,
      value,
      kind,
      ...(observation.sourceType === undefined ? {} : { sourceType: observation.sourceType }),
      ...(observation.evidenceIds === undefined ? {} : { evidenceIds: observation.evidenceIds }),
    });
    if (observation.sourceId !== undefined) {
      seasonalitySourceIds.add(observation.sourceId);
    }
  }

  if (negativeSeasonality > 0) {
    warnings.push(
      `seasonality ignored ${negativeSeasonality} negative observation${plural(negativeSeasonality, '')}`,
    );
  }

  const seasonalityIssue = seasonalityFailureReason(seasonalityObservations);
  if (seasonalitySourceIds.size > 1) {
    warnings.push('seasonality omitted: mixed sources');
  } else if (seasonalityIssue === undefined) {
    const seasonality = computeSeasonality(seasonalityObservations);
    if (seasonality === undefined) {
      warnings.push('seasonality unavailable: input could not produce a seasonal index');
    } else {
      metrics.seasonality = seasonality;
    }
  } else if (seasonalityIssue === 'mixed_value_kinds') {
    warnings.push('seasonality omitted: mixed value kinds (searchVolume vs trendIndex)');
  } else if (seasonalityIssue === 'mixed_source_types') {
    warnings.push('seasonality omitted: mixed source types');
  } else if (seasonalityIssue === 'insufficient_months') {
    warnings.push(`seasonality requires at least ${MIN_SEASONALITY_MONTHS} months of observations`);
  } else if (seasonalityIssue === 'non_positive_baseline') {
    warnings.push('seasonality omitted: non-positive baseline');
  } else {
    warnings.push('seasonality unavailable: no valid observations');
  }

  // --- Supply: listing count, reviews and prices from observed pages. -------
  const listings = input.listings;
  const listingEvidence = dedupeIds([
    ...input.evidenceIds,
    ...listings.flatMap((listing) => listing.evidenceIds ?? []),
  ]);

  if (listings.length === 0) {
    warnings.push('listing count unavailable: no observed listings');
  } else {
    metrics.listingCount = buildMetricValue({
      value: listings.length,
      unit: 'listings',
      sourceType: 'marketplace',
      methodology: 'count of observed listing pages supplied by caller',
      confidence: confidenceForSample(listings.length, 10),
      evidenceIds: listingEvidence,
    });
  }

  const reportedReviewCounts = listings.flatMap((listing) =>
    listing.reviewCount === undefined || !Number.isFinite(listing.reviewCount)
      ? []
      : [listing.reviewCount],
  );
  const reviewCounts = reportedReviewCounts.filter((count) => count >= 0);
  const negativeReviewCounts = reportedReviewCounts.length - reviewCounts.length;
  if (negativeReviewCounts > 0) {
    warnings.push(
      `ignored ${negativeReviewCounts} negative review count${plural(negativeReviewCounts, '')}`,
    );
  }

  if (reviewCounts.length === 0) {
    warnings.push('review count unavailable: no observed listing review counts');
  } else {
    metrics.reviewCount = buildMetricValue({
      value: reviewCounts.reduce((sum, count) => sum + count, 0),
      unit: 'reviews',
      sourceType: 'marketplace',
      methodology: `sum of review counts across ${reviewCounts.length} observed listings`,
      confidence: confidenceForSample(reviewCounts.length, 10),
      evidenceIds: listingEvidence,
    });
  }

  const prices = listings.flatMap((listing) =>
    listing.price === undefined || !Number.isFinite(listing.price) || listing.price < 0
      ? []
      : [listing.price],
  );
  if (prices.length === 0) {
    warnings.push('price metrics unavailable: no observed listing prices');
  } else {
    if (!knownCurrency) {
      warnings.push('currency unknown for price metrics');
    }

    const medianPrice = median(prices);
    const p25 = quantile(prices, 0.25);
    const p75 = quantile(prices, 0.75);
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);

    if (medianPrice === undefined || p25 === undefined || p75 === undefined) {
      warnings.push('price metrics unavailable: no observed listing prices');
    } else {
      const confidence = confidenceForSample(prices.length, 10);
      metrics.priceDistribution = {
        currency: monetaryUnit,
        sampleSize: prices.length,
        min: minPrice,
        max: maxPrice,
        median: medianPrice,
        p25,
        p75,
        sourceType: 'marketplace',
        methodology: `observed listing prices (${prices.length} listings), R-7 quantiles`,
        confidence,
        evidenceIds: listingEvidence,
      };
      metrics.medianPrice = buildMetricValue({
        value: medianPrice,
        unit: monetaryUnit,
        sourceType: 'marketplace',
        methodology: `median of ${prices.length} observed listing prices`,
        confidence,
        evidenceIds: listingEvidence,
      });
    }
  }

  // --- Sales and revenue: only sourced estimates with a methodology. --------
  const sourcedEstimates = input.salesEstimates.filter(
    (estimate) => estimate.methodology !== undefined && estimate.methodology.trim().length > 0,
  );
  const ignoredForMethodology = input.salesEstimates.length - sourcedEstimates.length;
  if (ignoredForMethodology > 0) {
    warnings.push(`sales estimates without methodology ignored: ${ignoredForMethodology}`);
  }

  const missingEstimateReason = (
    label: 'sales' | 'revenue',
    field: 'unitsSold' | 'revenue',
  ): string => {
    if (input.salesEstimates.length === 0) {
      return `estimated ${label} unavailable: no sales estimates provided`;
    }
    if (sourcedEstimates.length === 0) {
      return `estimated ${label} unavailable: all estimates lack methodology`;
    }
    return `estimated ${label} unavailable: sourced estimates lack ${field}`;
  };

  const estimatedSales = buildSalesMetric(sourcedEstimates, {
    read: (estimate) => estimate.unitsSold,
    unit: 'units',
  });
  if (estimatedSales === undefined) {
    warnings.push(missingEstimateReason('sales', 'unitsSold'));
  } else {
    metrics.estimatedSales = estimatedSales;
  }

  const estimatedRevenue = buildSalesMetric(sourcedEstimates, {
    read: (estimate) => estimate.revenue,
    unit: monetaryUnit,
  });
  if (estimatedRevenue === undefined) {
    warnings.push(missingEstimateReason('revenue', 'revenue'));
  } else {
    metrics.estimatedRevenue = estimatedRevenue;
    if (!knownCurrency) {
      warnings.push('currency unknown for estimated revenue');
    }
  }

  // --- Overall confidence: weighted means of present metrics only. ---------
  const contributions: { confidence: number; weight: number }[] = [];
  const add = (metric: MetricValue | undefined, weight: number): void => {
    if (metric !== undefined) {
      contributions.push({ confidence: metric.confidence, weight });
    }
  };

  add(metrics.searchDemand, 1);
  add(metrics.listingCount, 1);
  add(metrics.reviewCount, 1);
  add(metrics.medianPrice, 1);
  add(metrics.growthRate, 1);

  // Sales and revenue often come from the same estimate; weight the estimate
  // family once instead of double-counting one source.
  const estimateConfidences = [metrics.estimatedSales, metrics.estimatedRevenue].flatMap((metric) =>
    metric === undefined ? [] : [metric.confidence],
  );
  if (estimateConfidences.length > 0) {
    contributions.push({ confidence: Math.max(...estimateConfidences), weight: 3 });
  }

  if (metrics.seasonality !== undefined) {
    contributions.push({ confidence: metrics.seasonality.confidence, weight: 1 });
  }

  let confidence = 0;
  if (contributions.length > 0) {
    const weighted = contributions.reduce(
      (sum, contribution) => sum + contribution.confidence * contribution.weight,
      0,
    );
    const totalWeight = contributions.reduce((sum, contribution) => sum + contribution.weight, 0);
    confidence = Math.min(MAX_OVERALL_CONFIDENCE, clamp01(weighted / totalWeight));
  }

  const uniqueWarnings = [...new Set(warnings)];
  const status: MarketDataStatus =
    contributions.length === 0 ? 'insufficient_data' : uniqueWarnings.length > 0 ? 'partial' : 'ok';

  return {
    nicheId: input.nicheId,
    market: input.market,
    period: { start: input.period.start, end: input.period.end },
    ...metrics,
    confidence,
    status,
    warnings: uniqueWarnings,
  };
}
