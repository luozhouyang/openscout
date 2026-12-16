import type { ResearchArtifact, ResearchCoverage, ResearchGap } from '@openscout/contracts';

export interface CoverageListing {
  id: string;
  platformId: string;
  price?: number | undefined;
  sellerId?: string | undefined;
}
export interface CoverageInput {
  platforms: readonly string[];
  listings: readonly CoverageListing[];
  observationsFor: (listingId: string) => readonly { observedAt: string }[];
  reviewsFor: (listingId: string) => readonly unknown[];
}

export function computeCoverage(input: CoverageInput): ResearchCoverage {
  const platforms = new Set(input.platforms.map((p) => p.trim().toLowerCase()));
  const rows = input.listings.filter((listing) => platforms.has(listing.platformId.toLowerCase()));
  const priced =
    rows.length === 0 ? 0 : rows.filter((row) => row.price !== undefined).length / rows.length;
  const sellers = new Set(
    rows.flatMap((row) => (row.sellerId === undefined ? [] : [row.sellerId])),
  );
  const observationPoints = rows.reduce(
    (max, row) => Math.max(max, input.observationsFor(row.id).length),
    0,
  );
  const reviews = rows.reduce((sum, row) => sum + input.reviewsFor(row.id).length, 0);
  return { listings: rows.length, priced, sellers: sellers.size, observationPoints, reviews };
}

export function deriveUnknowns(coverage: ResearchCoverage): string[] {
  const unknowns: string[] = [];
  if (coverage.listings === 0) unknowns.push('listings');
  if (coverage.priced === 0) unknowns.push('price');
  if (coverage.observationPoints < 2) unknowns.push('growth', 'seasonality');
  if (coverage.reviews === 0) unknowns.push('customer_segments');
  if (coverage.sellers === 0) unknowns.push('sellers');
  return unknowns;
}

export function deriveGaps(
  coverage: ResearchCoverage,
  artifacts: readonly ResearchArtifact[],
): ResearchGap[] {
  const gaps: ResearchGap[] = [];
  if (coverage.listings === 0) {
    gaps.push({
      code: 'no_listings',
      blocks: ['market', 'competition', 'profit'],
      message:
        'No persisted listings for this platform yet; run search_marketplace_products with a concrete keyword query.',
    });
  }
  if (coverage.priced < 0.9 && coverage.listings > 0) {
    gaps.push({
      code: 'low_price_coverage',
      blocks: ['profit'],
      message: `Only ${Math.round(coverage.priced * 100)}% of listings have a price; call get_listing_observations with a listing id to capture its price history.`,
    });
  }
  if (coverage.observationPoints < 2 && coverage.listings > 0) {
    gaps.push({
      code: 'no_trend_points',
      blocks: ['growth', 'seasonality'],
      message: 'Fewer than two observation points; growth stays unknown.',
    });
  }
  if (coverage.reviews === 0) {
    gaps.push({
      code: 'no_reviews',
      blocks: ['customer'],
      message: 'No persisted reviews; customer segments stay unknown.',
    });
  }
  const stale = artifacts.filter((artifact) => artifact.status === 'stale').length;
  if (stale > 0) {
    gaps.push({
      code: 'stale_artifacts',
      blocks: ['report'],
      message: `${stale} artifact(s) are stale; recompute before publishing.`,
    });
  }
  return gaps;
}
