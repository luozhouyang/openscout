/**
 * Product discovery engine (spec §11.1).
 *
 * Groups comparable listings into niches, attaches the observed keyword and
 * trend evidence, and produces evidence-backed opportunity candidates. The
 * engine is fully deterministic: no randomness, no external calls, and no LLM
 * inference. When trend evidence is too thin the direction stays `unknown`
 * rather than guessing `rising`.
 */

import type { EvidenceReference } from '@product-scout/contracts';

import { clusterListings, normalizeTokens } from './clustering.ts';
import { classifyTrend, type TrendDirection, type TrendPoint } from './trend.ts';

export interface KeywordObservation {
  keyword: string;
  observedAt: string;
  value: number;
  evidenceId?: string;
  /** Optional 0–1 reliability of the source behind this observation. */
  sourceReliability?: number;
}

export interface DiscoveryTrendObservation extends TrendPoint {
  keyword: string;
  evidenceId?: string;
  /** Optional 0–1 reliability of the source behind this observation. */
  sourceReliability?: number;
}

export interface DiscoveryListing {
  id: string;
  title: string;
  /** Optional search keyword this listing was discovered through. */
  keyword?: string;
  reviewCount?: number;
  evidenceId?: string;
  /** Optional 0–1 reliability of the source behind this listing. */
  sourceReliability?: number;
}

export interface DiscoveryReview {
  id: string;
  listingId: string;
  rating?: number;
  content?: string;
  evidenceId?: string;
  /** Optional 0–1 reliability of the source behind this review. */
  sourceReliability?: number;
}

export interface DiscoveryOptions {
  /** Jaccard threshold for grouping listings. Defaults to 0.35. */
  similarityThreshold?: number;
  /** Minimum listings per niche. Values below 2 are raised to 2. */
  minClusterSize?: number;
  /** Maximum related product titles per result. Defaults to 12. */
  maxRelatedProducts?: number;
  /** Maximum keywords per result. Defaults to 8. */
  maxKeywords?: number;
}

export interface DiscoveryInput {
  keywordObservations?: readonly KeywordObservation[];
  trendObservations?: readonly DiscoveryTrendObservation[];
  listings?: readonly DiscoveryListing[];
  reviews?: readonly DiscoveryReview[];
  options?: DiscoveryOptions;
}

/** Result shape defined by spec §11.1. */
export interface DiscoveryResult {
  nicheId: string;
  nicheName: string;
  keywords: string[];
  relatedProducts: string[];
  listingIds: string[];
  trendDirection: TrendDirection;
  demandSignals: EvidenceReference[];
  opportunityHypothesis: string;
  confidence: number;
}

const DEFAULT_MIN_CLUSTER_SIZE = 2;
const DEFAULT_MAX_RELATED_PRODUCTS = 12;
const DEFAULT_MAX_KEYWORDS = 8;
const DEFAULT_SOURCE_RELIABILITY = 0.5;
const SAMPLE_SIZE_TARGET = 10;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Clamps a numeric option to a finite integer, falling back when invalid. */
function finiteIntegerOption(value: number | undefined, fallback: number, minimum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(minimum, Math.floor(value));
}

function uniqueCaseInsensitive(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(trimmed);
  }
  return unique;
}

function slugify(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'niche'
  );
}

/**
 * A keyword belongs to a cluster when all of its normalized tokens are present
 * in the cluster, or when at least 75% of them are. The tolerant branch keeps
 * longer search phrases such as "botanical wall art print decor" attached to
 * a cluster without matching unrelated categories.
 */
function keywordMatchesCluster(
  clusterTokens: ReadonlySet<string>,
  keywordTokens: readonly string[],
): boolean {
  if (keywordTokens.length === 0) {
    return false;
  }

  let matches = 0;
  for (const token of keywordTokens) {
    if (clusterTokens.has(token)) {
      matches += 1;
    }
  }

  return matches === keywordTokens.length || matches / keywordTokens.length >= 0.75;
}

function hasEvidenceId(observation: { evidenceId?: string }): boolean {
  return typeof observation.evidenceId === 'string' && observation.evidenceId.trim().length > 0;
}

function hasValidTimestamp(observedAt: string): boolean {
  return Number.isFinite(Date.parse(observedAt));
}

/** Keyword observations need evidence, a finite value and a parseable date. */
function isUsableKeywordObservation(observation: KeywordObservation): boolean {
  return (
    hasEvidenceId(observation) &&
    Number.isFinite(observation.value) &&
    hasValidTimestamp(observation.observedAt)
  );
}

/** Trend observations need evidence, a finite value and a parseable date. */
function isUsableTrendObservation(observation: DiscoveryTrendObservation): boolean {
  return (
    hasEvidenceId(observation) &&
    Number.isFinite(observation.value) &&
    hasValidTimestamp(observation.observedAt)
  );
}

/**
 * Canonical grouping key for a keyword. Token order, case and punctuation do
 * not create separate series; two labels with the same normalized token set are
 * the same keyword.
 */
function keywordGroupKey(keyword: string): string {
  const tokens = normalizeTokens(keyword);
  return tokens.length > 0 ? [...tokens].sort().join(' ') : keyword.trim().toLowerCase();
}

interface KeywordTrendSeries {
  keyword: string;
  points: TrendPoint[];
}

/**
 * Groups trend observations by keyword and builds one series per keyword.
 * Timestamps are bucketed by parsed epoch so the same instant expressed with
 * different ISO strings is not double-counted. Keywords with fewer than two
 * distinct timestamps are dropped: a single observation is not a trend.
 */
function buildKeywordTrendSeries(
  observations: readonly DiscoveryTrendObservation[],
): KeywordTrendSeries[] {
  const groups = new Map<string, { keyword: string; buckets: Map<number, number[]> }>();

  for (const observation of observations) {
    const epoch = Date.parse(observation.observedAt);
    if (!Number.isFinite(epoch)) {
      continue;
    }

    const key = keywordGroupKey(observation.keyword);
    let group = groups.get(key);
    if (!group) {
      group = { keyword: observation.keyword, buckets: new Map<number, number[]>() };
      groups.set(key, group);
    }

    const values = group.buckets.get(epoch);
    if (values) {
      values.push(observation.value);
    } else {
      group.buckets.set(epoch, [observation.value]);
    }
  }

  const series: KeywordTrendSeries[] = [];
  for (const group of groups.values()) {
    if (group.buckets.size < 2) {
      continue;
    }

    const points = [...group.buckets.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([epoch, values]) => ({
        observedAt: new Date(epoch).toISOString(),
        value: values.reduce((sum, value) => sum + value, 0) / values.length,
      }));

    series.push({ keyword: group.keyword, points });
  }

  return series;
}

interface AggregatedTrend {
  direction: TrendDirection;
  /** Total valid points across classifiable keyword series. */
  pointCount: number;
}

/**
 * Classifies each keyword series independently and combines them with a strict
 * majority rule. Keywords are never pooled into one synthetic series, so two
 * one-off observations cannot manufacture a trend.
 */
function aggregateTrendDirections(seriesList: readonly KeywordTrendSeries[]): AggregatedTrend {
  const directions: TrendDirection[] = [];
  let pointCount = 0;

  for (const series of seriesList) {
    const direction = classifyTrend(series.points);
    if (direction === 'unknown') {
      continue;
    }
    directions.push(direction);
    pointCount += series.points.length;
  }

  if (directions.length === 0) {
    return { direction: 'unknown', pointCount: 0 };
  }

  const counts: Record<'rising' | 'stable' | 'declining', number> = {
    rising: 0,
    stable: 0,
    declining: 0,
  };
  for (const direction of directions) {
    if (direction === 'rising' || direction === 'stable' || direction === 'declining') {
      counts[direction] += 1;
    }
  }

  const majority = directions.length / 2;
  const winner = (['rising', 'stable', 'declining'] as const).find(
    (direction) => counts[direction] > majority,
  );

  return { direction: winner ?? 'unknown', pointCount };
}

function averageReliability(values: readonly (number | undefined)[]): number {
  const defined = values
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .map(clamp01);

  if (defined.length === 0) {
    return DEFAULT_SOURCE_RELIABILITY;
  }

  return defined.reduce((sum, value) => sum + value, 0) / defined.length;
}

interface ConfidenceInput {
  listingCount: number;
  listingsWithEvidence: number;
  reliabilityValues: readonly (number | undefined)[];
  trendPointCount: number;
}

/**
 * Confidence combines three observable factors from the brief: sample size,
 * source reliability, and evidence coverage. The trend factor only rewards a
 * series that was long enough to classify.
 */
function computeConfidence(input: ConfidenceInput): number {
  const sampleScore = Math.min(
    1,
    Math.log2(1 + input.listingCount) / Math.log2(1 + SAMPLE_SIZE_TARGET),
  );
  const coverageScore =
    input.listingCount === 0 ? 0 : input.listingsWithEvidence / input.listingCount;
  const reliabilityScore = averageReliability(input.reliabilityValues);
  const trendScore = input.trendPointCount >= 2 ? 1 : 0;

  const score =
    0.3 * sampleScore + 0.3 * coverageScore + 0.25 * reliabilityScore + 0.15 * trendScore;

  return roundToTwoDecimals(clamp01(score));
}

function hypothesisFor(nicheName: string, trendDirection: TrendDirection): string {
  switch (trendDirection) {
    case 'rising':
      return `Demand for "${nicheName}" is rising in the observed data; validate differentiation and price positioning before sourcing inventory.`;
    case 'declining':
      return `Demand for "${nicheName}" is declining in the observed data; avoid inventory-heavy commitments unless a differentiated angle is proven.`;
    case 'stable':
      return `Demand for "${nicheName}" is stable in the observed data; compete on differentiation, bundle design, and retail margin.`;
    case 'unknown':
      return `Trend evidence for "${nicheName}" is insufficient to classify; collect more observations before committing inventory.`;
  }
}

class DemandSignalCollector {
  private readonly signals: EvidenceReference[] = [];
  private readonly seen = new Set<string>();

  add(evidenceId: string | undefined, fieldPath: string, reliability?: number): void {
    if (!evidenceId || evidenceId.trim().length === 0) {
      return;
    }

    const key = `${evidenceId}|${fieldPath}`;
    if (this.seen.has(key)) {
      return;
    }
    this.seen.add(key);

    const reference: EvidenceReference = { evidenceId, fieldPath };
    if (typeof reliability === 'number' && Number.isFinite(reliability)) {
      reference.confidence = clamp01(reliability);
    }
    this.signals.push(reference);
  }

  toArray(): EvidenceReference[] {
    return [...this.signals];
  }

  get size(): number {
    return this.signals.length;
  }
}

/**
 * Discovers evidence-backed product opportunities from keyword, trend, listing
 * and review observations.
 *
 * Only clusters with at least two listings and at least one evidence reference
 * become results. This enforces the "isolated listings are not niches" and
 * "every demand signal references evidence" rules.
 */
export function discoverProductOpportunities(input: DiscoveryInput): DiscoveryResult[] {
  const keywordObservations = input.keywordObservations ?? [];
  const trendObservations = input.trendObservations ?? [];
  const reviews = input.reviews ?? [];

  // First occurrence wins for duplicate listing ids. Without this, the same
  // real listing could satisfy the minimum niche size on its own.
  const listingsById = new Map<string, DiscoveryListing>();
  const listings: DiscoveryListing[] = [];
  for (const listing of input.listings ?? []) {
    if (listingsById.has(listing.id)) {
      continue;
    }
    listingsById.set(listing.id, listing);
    listings.push(listing);
  }

  if (listings.length === 0) {
    return [];
  }

  const minClusterSize = finiteIntegerOption(
    input.options?.minClusterSize,
    DEFAULT_MIN_CLUSTER_SIZE,
    DEFAULT_MIN_CLUSTER_SIZE,
  );
  const maxRelatedProducts = finiteIntegerOption(
    input.options?.maxRelatedProducts,
    DEFAULT_MAX_RELATED_PRODUCTS,
    1,
  );
  const maxKeywords = finiteIntegerOption(input.options?.maxKeywords, DEFAULT_MAX_KEYWORDS, 1);

  const similarityThreshold = input.options?.similarityThreshold;
  const clusters = clusterListings(
    listings.map((listing) => ({ id: listing.id, title: listing.title })),
    {
      minClusterSize,
      ...(similarityThreshold === undefined ? {} : { threshold: similarityThreshold }),
    },
  );

  const results: DiscoveryResult[] = [];
  const usedNicheIds = new Map<string, number>();

  for (const cluster of clusters) {
    const clusterListings = cluster.listingIds
      .map((listingId) => listingsById.get(listingId))
      .filter((listing): listing is DiscoveryListing => listing !== undefined);

    if (clusterListings.length < minClusterSize) {
      continue;
    }

    // The cluster matches both title tokens and the discovery keywords recorded
    // on its listings, so a keyword-backed trend is not lost when the keyword
    // does not literally appear in the title.
    const clusterMatchTokens = new Set(cluster.keywords);
    for (const listing of clusterListings) {
      if (!listing.keyword) {
        continue;
      }
      for (const token of normalizeTokens(listing.keyword)) {
        clusterMatchTokens.add(token);
      }
    }

    // Unevidenced or malformed observations are excluded before they can
    // influence direction, evidence, reliability or the confidence bonus.
    const matchedKeywords = keywordObservations.filter(
      (observation) =>
        isUsableKeywordObservation(observation) &&
        keywordMatchesCluster(clusterMatchTokens, normalizeTokens(observation.keyword)),
    );
    const matchedTrends = trendObservations.filter(
      (observation) =>
        isUsableTrendObservation(observation) &&
        keywordMatchesCluster(clusterMatchTokens, normalizeTokens(observation.keyword)),
    );
    const clusterListingIds = new Set(clusterListings.map((listing) => listing.id));
    const matchedReviews = reviews.filter(
      (review) => hasEvidenceId(review) && clusterListingIds.has(review.listingId),
    );

    const demandSignals = new DemandSignalCollector();
    for (const listing of clusterListings) {
      demandSignals.add(listing.evidenceId, 'listing.title', listing.sourceReliability);
    }
    for (const review of matchedReviews) {
      demandSignals.add(review.evidenceId, 'review.content', review.sourceReliability);
    }
    for (const observation of matchedKeywords) {
      demandSignals.add(observation.evidenceId, 'keyword.value', observation.sourceReliability);
    }
    for (const observation of matchedTrends) {
      demandSignals.add(observation.evidenceId, 'trend.value', observation.sourceReliability);
    }

    // Without evidence there is no defensible demand signal, so no result.
    if (demandSignals.size === 0) {
      continue;
    }

    const { direction: trendDirection, pointCount: trendPointCount } = aggregateTrendDirections(
      buildKeywordTrendSeries(matchedTrends),
    );

    const relatedProducts = uniqueCaseInsensitive(
      clusterListings.map((listing) => listing.title),
    ).slice(0, maxRelatedProducts);

    const explicitKeywords = uniqueCaseInsensitive(
      matchedKeywords.map((observation) => observation.keyword),
    );
    const keywords = uniqueCaseInsensitive([...explicitKeywords, ...cluster.keywords]).slice(
      0,
      maxKeywords,
    );

    const nicheName = cluster.label.length > 0 ? cluster.label : cluster.id;
    const baseNicheId = `niche:${slugify(nicheName)}`;
    const occurrence = (usedNicheIds.get(baseNicheId) ?? 0) + 1;
    usedNicheIds.set(baseNicheId, occurrence);

    const reliabilityValues: (number | undefined)[] = [
      ...clusterListings.map((listing) => listing.sourceReliability),
      ...matchedKeywords.map((observation) => observation.sourceReliability),
      ...matchedTrends.map((observation) => observation.sourceReliability),
      ...matchedReviews.map((review) => review.sourceReliability),
    ];

    results.push({
      nicheId: occurrence === 1 ? baseNicheId : `${baseNicheId}-${occurrence}`,
      nicheName,
      keywords,
      relatedProducts,
      listingIds: clusterListings.map((listing) => listing.id),
      trendDirection,
      demandSignals: demandSignals.toArray(),
      opportunityHypothesis: hypothesisFor(nicheName, trendDirection),
      confidence: computeConfidence({
        listingCount: clusterListings.length,
        listingsWithEvidence: clusterListings.filter((listing) => Boolean(listing.evidenceId))
          .length,
        reliabilityValues,
        trendPointCount,
      }),
    });
  }

  return results;
}
