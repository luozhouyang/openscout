import type {
  Evidence,
  ListingObservation,
  TrendListingViewInput,
  TrendListingViewResult,
} from '@product-scout/contracts';
import type { ListingRecord } from '@product-scout/database';
import { AppError } from '@product-scout/shared';

export interface ListingTrendServiceDeps {
  listings: {
    findById(id: string): ListingRecord | undefined;
    listByProduct(productId: string): ListingRecord[];
  };
  observations: {
    listByListing(listingId: string, range?: { from?: string; to?: string }): ListingObservation[];
  };
  evidence?: { findByIds(ids: string[]): Evidence[] };
  now?: () => string;
}

type ListingTrendView = TrendListingViewResult['listings'][number];
type ListingTrendSeries = ListingTrendView['series'][number];
type ListingTrendPoint = ListingTrendSeries['points'][number];
type ListingTrendMetric = ListingTrendSeries['metric'];

interface SeriesBuilder {
  metric: ListingTrendMetric;
  sourceId: string;
  rankKind?: string;
  unit: string;
  points: ListingTrendPoint[];
}

const LOCAL_WARNING = 'local_observations';
const OBSERVATION_PROXY_WARNING = 'listing_observation_proxy';

function isUsable(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0;
}

function comparePoints(left: ListingTrendPoint, right: ListingTrendPoint): number {
  const byAt = left.at.localeCompare(right.at);
  if (byAt !== 0) return byAt;
  return (left.evidenceId ?? '').localeCompare(right.evidenceId ?? '');
}

function compareSeries(left: ListingTrendSeries, right: ListingTrendSeries): number {
  return (
    left.metric.localeCompare(right.metric) ||
    left.sourceId.localeCompare(right.sourceId) ||
    left.unit.localeCompare(right.unit) ||
    (left.rankKind ?? '').localeCompare(right.rankKind ?? '')
  );
}

export class ListingTrendService {
  constructor(private readonly deps: ListingTrendServiceDeps) {}

  getListingView(input: TrendListingViewInput): TrendListingViewResult {
    const listings = this.resolveListings(input);
    const views = listings.map((listing) => this.buildListingView(listing, input));
    return {
      status: views.some((view) => view.status === 'ok') ? 'ok' : 'insufficient_data',
      listings: views,
      warnings: [LOCAL_WARNING, OBSERVATION_PROXY_WARNING],
    };
  }

  private resolveListings(input: TrendListingViewInput): ListingRecord[] {
    if (input.listingId !== undefined) {
      const listing = this.deps.listings.findById(input.listingId);
      if (listing === undefined) {
        throw new AppError(
          'INVALID_INPUT',
          `LISTING_NOT_FOUND: listing ${input.listingId} does not exist`,
          {
            context: { listingId: input.listingId },
          },
        );
      }
      return [listing];
    }
    if (input.productId !== undefined) {
      return this.deps.listings.listByProduct(input.productId);
    }
    throw new AppError('INVALID_INPUT', 'listingId or productId is required');
  }

  private buildListingView(listing: ListingRecord, input: TrendListingViewInput): ListingTrendView {
    const range =
      input.from === undefined && input.to === undefined
        ? undefined
        : {
            ...(input.from === undefined ? {} : { from: input.from }),
            ...(input.to === undefined ? {} : { to: input.to }),
          };
    const all = this.deps.observations.listByListing(listing.id, range);
    const backed = all.filter(
      (row) => typeof row.evidenceId === 'string' && row.evidenceId.trim().length > 0,
    );
    const warnings = new Set<string>([LOCAL_WARNING]);
    if (backed.length < all.length) {
      warnings.add('observations_without_evidence_excluded');
    }
    const evidenceIds = [...new Set(backed.map((row) => row.evidenceId!))];
    const evidenceRows = this.deps.evidence?.findByIds(evidenceIds) ?? [];
    const evidenceById = new Map(evidenceRows.map((row) => [row.id, row]));
    const groups = new Map<string, SeriesBuilder>();

    const add = (
      metric: ListingTrendMetric,
      sourceId: string,
      unit: string,
      at: string,
      value: number,
      evidenceId: string,
      options: { rankKind?: string; currency?: string } = {},
    ): void => {
      const key = `${metric}\u0000${sourceId}\u0000${unit}\u0000${options.rankKind ?? ''}`;
      const existing = groups.get(key) ?? {
        metric,
        sourceId,
        unit,
        points: [],
        ...(options.rankKind === undefined ? {} : { rankKind: options.rankKind }),
      };
      existing.points.push({
        at,
        value,
        evidenceId,
        ...(options.currency === undefined ? {} : { currency: options.currency }),
      });
      groups.set(key, existing);
    };

    const currencies = new Set<string>();
    for (const row of backed) {
      const evidenceId = row.evidenceId!;
      const metadata = evidenceById.get(evidenceId)?.metadata;
      const rawRankKind = metadata?.['rankKind'];
      const rankKind =
        typeof rawRankKind === 'string' && rawRankKind.trim().length > 0
          ? rawRankKind.trim()
          : 'unknown';
      const sourceId = row.sourceId;
      const at = row.observedAt;

      if (isUsable(row.price)) {
        const trimmedCurrency = typeof row.currency === 'string' ? row.currency.trim() : '';
        const currency = trimmedCurrency.length > 0 ? trimmedCurrency : 'unknown';
        if (trimmedCurrency.length > 0) {
          currencies.add(trimmedCurrency);
        }
        add('price', sourceId, currency, at, row.price, evidenceId, { currency });
      }
      if (isUsable(row.rating)) {
        add('rating', sourceId, 'score', at, row.rating, evidenceId);
      }
      if (isUsable(row.reviewCount)) {
        add('reviewCount', sourceId, 'count', at, row.reviewCount, evidenceId);
      }
      if (isUsable(row.rank) && row.rank > 0) {
        add('rank', sourceId, 'position', at, row.rank, evidenceId, { rankKind });
      }
    }

    if (currencies.size > 1) {
      warnings.add('mixed_currencies');
    }
    const series: ListingTrendSeries[] = [...groups.values()]
      .map((group) => ({
        ...group,
        points: [...group.points].sort(comparePoints),
      }))
      .sort(compareSeries);
    const hasTrend = series.some((item) => item.points.length >= 2);
    if (!hasTrend) {
      warnings.add('needs_at_least_two_observations');
    }
    for (const item of series) {
      if (item.points.length < 2) {
        warnings.add(`${item.metric}_needs_two_points:${item.sourceId}`);
      }
    }

    const timestamps = backed.map((row) => row.observedAt).sort();
    const earliestAt = timestamps[0];
    const latestAt = timestamps[timestamps.length - 1];
    return {
      status: hasTrend ? 'ok' : 'insufficient_data',
      listing: {
        id: listing.id,
        platform: listing.platformId,
        externalId: listing.externalId,
        ...(listing.title === undefined ? {} : { title: listing.title }),
      },
      series,
      coverage: {
        observationCount: backed.length,
        ...(earliestAt === undefined ? {} : { earliestAt }),
        ...(latestAt === undefined ? {} : { latestAt }),
      },
      warnings: [...warnings],
    };
  }
}
