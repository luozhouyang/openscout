import type {
  KeywordDetail,
  KeywordListInput,
  KeywordListResult,
  KeywordMetricEstimate,
  KeywordMetricImportRequest,
  KeywordMetricImportResult,
  KeywordMetricName,
  KeywordSummary,
  ProductKeywordInsight,
  ProductKeywordsResult,
  ProductObservedKeyword,
} from '@product-scout/contracts';
import type {
  EvidenceRepository,
  KeywordMetricEstimateRecord,
  KeywordMetricEstimateRepository,
  KeywordObservedRecord,
  KeywordRepository,
  KeywordSerpRepository,
  KeywordSerpResultType,
  ListingRepository,
  ProductLinkRepository,
  ProductRepository,
} from '@product-scout/database';
import { AppError, newId } from '@product-scout/shared';

export interface KeywordServiceDeps {
  keywords: KeywordRepository;
  serp: KeywordSerpRepository;
  metrics: KeywordMetricEstimateRepository;
  products: ProductRepository;
  links: ProductLinkRepository;
  listings: ListingRepository;
  evidence: EvidenceRepository;
  createId?: () => string;
  now?: () => string;
}

export interface RecordSearchSnapshotResultInput {
  externalId: string;
  /** 1-based result position on the search page. */
  position?: number | undefined;
  resultType?: KeywordSerpResultType | undefined;
  title?: string | undefined;
  url?: string | undefined;
  price?: number | undefined;
  currency?: string | undefined;
  rating?: number | undefined;
  reviewCount?: number | undefined;
}

export interface RecordSearchSnapshotInput {
  term: string;
  marketId?: string | undefined;
  platform: string;
  queryText?: string | undefined;
  observedAt: string;
  sourceUrl: string;
  sourceTaskId?: string | undefined;
  pageIndex?: number | undefined;
  results: RecordSearchSnapshotResultInput[];
}

export interface RecordSearchSnapshotOutput {
  snapshotId: string;
  resultCount: number;
}

interface LatestKeywordMetrics {
  latestSearchVolume?: number | undefined;
  latestTrendIndex?: number | undefined;
  latestMetricAt?: string | undefined;
  latestEstimate?: KeywordMetricEstimate | undefined;
}

/** Latest observation/estimate values for one keyword, never fabricated. */
type MetricEnrichment = Map<string, LatestKeywordMetrics>;

function timestamp(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function estimateTimestamp(estimate: KeywordMetricEstimateRecord): string {
  return estimate.observedAt ?? estimate.createdAt;
}

function latestEstimateFor(
  estimates: readonly KeywordMetricEstimateRecord[],
  metric: KeywordMetricName,
): KeywordMetricEstimateRecord | undefined {
  return estimates.filter((estimate) => estimate.metric === metric).sort(compareEstimates)[0];
}

function compareEstimates(
  left: KeywordMetricEstimateRecord,
  right: KeywordMetricEstimateRecord,
): number {
  return (
    timestamp(estimateTimestamp(right)) - timestamp(estimateTimestamp(left)) ||
    timestamp(right.createdAt) - timestamp(left.createdAt) ||
    right.id.localeCompare(left.id)
  );
}

function groupByKeyword(
  records: readonly KeywordMetricEstimateRecord[],
): Map<string, KeywordMetricEstimateRecord[]> {
  const grouped = new Map<string, KeywordMetricEstimateRecord[]>();
  for (const record of records) {
    const bucket = grouped.get(record.keywordId);
    if (bucket === undefined) {
      grouped.set(record.keywordId, [record]);
    } else {
      bucket.push(record);
    }
  }
  return grouped;
}

/**
 * Read, snapshot and metric service for keyword research.
 *
 * Counts and ranks come from persisted observations only. A keyword with no
 * snapshot reports zero counts and no latest timestamp; metric fields stay
 * absent unless an observation or estimate actually carries them.
 */
export class KeywordService {
  private readonly createId: () => string;
  private readonly now: () => string;

  constructor(private readonly deps: KeywordServiceDeps) {
    this.createId = deps.createId ?? newId;
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  list(input: KeywordListInput = {}): KeywordListResult {
    const page = this.deps.serp.listKeywordSummaries({
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.marketId === undefined ? {} : { marketId: input.marketId }),
      ...(input.platformId === undefined ? {} : { platformId: input.platformId }),
      limit: input.limit ?? 50,
      offset: input.offset ?? 0,
    });
    const enrichment = this.loadMetricEnrichment(page.items.map((item) => item.id));

    return {
      items: page.items.map((item): KeywordSummary => {
        const metrics = enrichment.get(item.id);
        return {
          ...item,
          ...(metrics?.latestSearchVolume === undefined
            ? {}
            : { latestSearchVolume: metrics.latestSearchVolume }),
          ...(metrics?.latestTrendIndex === undefined
            ? {}
            : { latestTrendIndex: metrics.latestTrendIndex }),
          ...(metrics?.latestMetricAt === undefined
            ? {}
            : { latestMetricAt: metrics.latestMetricAt }),
        };
      }),
      total: page.total,
    };
  }

  get(id: string): KeywordDetail | undefined {
    const keyword = this.deps.keywords.findById(id);
    if (keyword === undefined) {
      return undefined;
    }

    return {
      keyword,
      snapshots: this.deps.serp.listSnapshots(id),
      products: this.deps.serp.listProductsForKeyword(id),
      observations: this.deps.keywords.listObservations([id], 100),
      trendPoints: this.deps.keywords.listTrends({ keywordIds: [id], limit: 100 }),
      estimates: this.deps.metrics.listByKeyword(id, 100),
    };
  }

  getProductKeywords(productId: string): ProductKeywordsResult {
    const product = this.deps.products.findById(productId);
    if (product === undefined) {
      throw new AppError('INVALID_INPUT', `PRODUCT_NOT_FOUND: product ${productId}`);
    }

    const observed: ProductObservedKeyword[] = this.deps.serp
      .listObservedForProduct(productId)
      .map((row) => toObservedKeyword(row));
    const links = this.deps.links.listKeywords(productId);
    const keywordIds = [
      ...new Set([...links.map((link) => link.keywordId), ...observed.map((row) => row.keywordId)]),
    ];
    const keywordById = new Map(
      this.deps.keywords.listByIds(keywordIds).map((keyword) => [keyword.id, keyword]),
    );
    const enrichment = this.loadMetricEnrichment(keywordIds);

    const keywords: ProductKeywordInsight[] = [];
    for (const link of links) {
      const keyword = keywordById.get(link.keywordId);
      if (keyword === undefined) {
        continue;
      }
      const metrics = enrichment.get(link.keywordId);
      keywords.push({
        keywordId: link.keywordId,
        term: keyword.term,
        ...(keyword.marketId === undefined ? {} : { marketId: keyword.marketId }),
        origin: link.origin,
        status: link.status,
        sourceKind: link.sourceKind,
        ...(link.confidence === undefined ? {} : { confidence: link.confidence }),
        ...(metrics?.latestSearchVolume === undefined
          ? {}
          : { latestSearchVolume: metrics.latestSearchVolume }),
        ...(metrics?.latestTrendIndex === undefined
          ? {}
          : { latestTrendIndex: metrics.latestTrendIndex }),
        ...(metrics?.latestMetricAt === undefined
          ? {}
          : { latestMetricAt: metrics.latestMetricAt }),
        ...(metrics?.latestEstimate === undefined
          ? {}
          : { latestEstimate: metrics.latestEstimate }),
      });
    }

    return { productId, keywords, observed };
  }

  /**
   * Persist one observed search-results page as evidence plus a snapshot.
   *
   * Every result with a valid position is stored, even when its listing is not
   * local yet; only the `listingId` link is absent. The caller is responsible
   * for running this inside its collection transaction.
   */
  recordSearchSnapshot(input: RecordSearchSnapshotInput): RecordSearchSnapshotOutput {
    const term = input.term.trim();
    const keyword = this.deps.keywords.ensureKeyword(term, input.marketId);
    const queryText = input.queryText?.trim();
    const observedAt = input.observedAt;
    const evidenceId = this.createId();

    const evidence = this.deps.evidence.insert({
      id: evidenceId,
      sourceType: 'marketplace',
      sourceId: input.platform,
      sourceUrl: input.sourceUrl,
      observedAt,
      collectedAt: this.now(),
      fieldPath: 'serp.results',
      rawValue: JSON.stringify({ queryText: queryText ?? term, results: input.results }),
      methodology: 'keyword_serp_snapshot',
      metadata: {
        ...(input.sourceTaskId === undefined ? {} : { taskId: input.sourceTaskId }),
        ...(input.pageIndex === undefined ? {} : { pageIndex: input.pageIndex }),
      },
    });

    const results = input.results.flatMap((result) => {
      const externalId = result.externalId.trim();
      const position = result.position;
      if (
        externalId.length === 0 ||
        position === undefined ||
        !Number.isInteger(position) ||
        position <= 0
      ) {
        return [];
      }
      const listing = this.deps.listings.findByPlatformExternalId(input.platform, externalId);
      return [
        {
          position,
          resultType: result.resultType ?? 'unknown',
          ...(listing === undefined ? {} : { listingId: listing.id }),
          platform: input.platform,
          listingExternalId: externalId,
          ...(result.title === undefined ? {} : { title: result.title }),
          ...(result.url === undefined ? {} : { url: result.url }),
          ...(result.price === undefined ? {} : { price: result.price }),
          ...(result.currency === undefined ? {} : { currency: result.currency }),
          ...(result.rating === undefined ? {} : { rating: result.rating }),
          ...(result.reviewCount === undefined ? {} : { reviewCount: result.reviewCount }),
          evidenceId: evidence.id,
        },
      ];
    });

    const saved = this.deps.serp.saveSnapshot({
      keywordId: keyword.id,
      platformId: input.platform,
      ...(keyword.marketId === undefined ? {} : { marketId: keyword.marketId }),
      queryText: queryText === undefined || queryText.length === 0 ? term : queryText,
      observedAt,
      ...(input.sourceTaskId === undefined ? {} : { sourceTaskId: input.sourceTaskId }),
      ...(input.pageIndex === undefined ? {} : { pageIndex: input.pageIndex }),
      evidenceId: evidence.id,
      results,
    });

    return { snapshotId: saved.snapshotId, resultCount: saved.resultCount };
  }

  /** Reserved for the extraction agent; fails closed until it is wired. */
  extractProductKeywords(_productId: string): ProductKeywordsResult {
    throw new AppError('NOT_IMPLEMENTED', 'keyword extraction is not implemented yet');
  }

  /** Reserved for the metric-import agent; fails closed until it is wired. */
  importMetrics(_input: KeywordMetricImportRequest): KeywordMetricImportResult {
    throw new AppError('NOT_IMPLEMENTED', 'keyword metric import is not implemented yet');
  }

  private loadMetricEnrichment(keywordIds: readonly string[]): MetricEnrichment {
    const ids = [...new Set(keywordIds.filter((id) => id.trim().length > 0))];
    const enrichment: MetricEnrichment = new Map();
    if (ids.length === 0) {
      return enrichment;
    }

    const volumeObservations = this.deps.keywords.latestObservationsByKeywordIds(
      ids,
      'searchVolume',
    );
    const trendObservations = this.deps.keywords.latestObservationsByKeywordIds(ids, 'trendIndex');
    const estimatesByKeyword = groupByKeyword(this.deps.metrics.latestByKeywordIds(ids));
    const volumeByKeyword = new Map(
      volumeObservations.map((observation) => [observation.keywordId, observation]),
    );
    const trendByKeyword = new Map(
      trendObservations.map((observation) => [observation.keywordId, observation]),
    );

    for (const keywordId of ids) {
      const volumeObservation = volumeByKeyword.get(keywordId);
      const trendObservation = trendByKeyword.get(keywordId);
      const estimates = estimatesByKeyword.get(keywordId) ?? [];
      const volumeEstimate = latestEstimateFor(estimates, 'search_volume');
      const trendEstimate = latestEstimateFor(estimates, 'trend_index');

      let latestSearchVolume = volumeObservation?.searchVolume;
      if (
        volumeEstimate !== undefined &&
        (latestSearchVolume === undefined ||
          timestamp(estimateTimestamp(volumeEstimate)) >
            timestamp(volumeObservation?.observedAt)) &&
        Number.isInteger(volumeEstimate.value)
      ) {
        latestSearchVolume = volumeEstimate.value;
      }

      let latestTrendIndex = trendObservation?.trendIndex;
      if (
        trendEstimate !== undefined &&
        (latestTrendIndex === undefined ||
          timestamp(estimateTimestamp(trendEstimate)) > timestamp(trendObservation?.observedAt))
      ) {
        latestTrendIndex = trendEstimate.value;
      }

      const latestMetricAt = latestMetricTimestamp([
        volumeObservation?.observedAt,
        trendObservation?.observedAt,
        ...estimates.map((estimate) => estimateTimestamp(estimate)),
      ]);
      const latestEstimate = [...estimates].sort(compareEstimates)[0];

      enrichment.set(keywordId, {
        ...(latestSearchVolume === undefined ? {} : { latestSearchVolume }),
        ...(latestTrendIndex === undefined ? {} : { latestTrendIndex }),
        ...(latestMetricAt === undefined ? {} : { latestMetricAt }),
        ...(latestEstimate === undefined ? {} : { latestEstimate }),
      });
    }

    return enrichment;
  }
}

function latestMetricTimestamp(values: readonly (string | undefined)[]): string | undefined {
  let latest: string | undefined;
  let latestValue = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    const parsed = timestamp(value);
    if (value !== undefined && parsed > latestValue) {
      latest = value;
      latestValue = parsed;
    }
  }
  return latest;
}

function toObservedKeyword(row: KeywordObservedRecord): ProductObservedKeyword {
  return {
    keywordId: row.keywordId,
    term: row.term,
    ...(row.marketId === undefined ? {} : { marketId: row.marketId }),
    bestRank: row.bestRank,
    latestRank: row.latestRank,
    appearances: row.appearances,
    sponsoredAppearances: row.sponsoredAppearances,
    lastSeenAt: row.lastSeenAt,
    platforms: row.platforms,
    ...(row.latestEvidenceId === undefined ? {} : { latestEvidenceId: row.latestEvidenceId }),
  };
}
