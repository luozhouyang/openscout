import type { ProductReviewSummary, RatingDistributionBucket } from '@openscout/contracts';

import { useT } from '../../i18n';
import { MISSING_VALUE } from './format';

type DistributionBucket = {
  rating: number;
  ratio?: number | undefined;
  count?: number | undefined;
};

type SampleRatingBucket = ProductReviewSummary['ratingDistribution'][number];

export interface ReviewRatingDistributionProps {
  /** Product or listing histogram declared by the platform page. */
  declared: readonly RatingDistributionBucket[] | undefined;
  /** Histogram computed from collected review rows. */
  sample: readonly SampleRatingBucket[] | undefined;
}

function hasDistributionData(buckets: readonly DistributionBucket[] | undefined): boolean {
  return (buckets ?? []).some(
    (bucket) => (bucket.ratio !== undefined && bucket.ratio > 0) || (bucket.count ?? 0) > 0,
  );
}

function formatRatio(ratio: number): string {
  const percent = ratio * 100;
  if (percent > 0 && percent < 1) {
    return '<1%';
  }
  return `${Math.round(percent)}%`;
}

/**
 * One 1–5 star histogram with an explicit provenance label.
 *
 * A platform-declared histogram is preferred when the listing page exposed
 * one; otherwise the distribution is computed from collected sample rows.
 * Neither source is ever presented as the other.
 */
export function ReviewRatingDistribution({ declared, sample }: ReviewRatingDistributionProps) {
  const t = useT();
  const useDeclared = hasDistributionData(declared);
  const buckets: readonly DistributionBucket[] = useDeclared
    ? [...(declared ?? [])].sort((left, right) => right.rating - left.rating)
    : [...(sample ?? [])].sort((left, right) => right.rating - left.rating);

  if (!hasDistributionData(buckets)) {
    return <p className="text-sm text-muted-foreground">{t('products.reviews.noDistribution')}</p>;
  }

  const countTotal = buckets.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0);
  const sourceLabel = t(
    useDeclared
      ? 'products.reviews.distribution.source.declared'
      : 'products.reviews.distribution.source.sample',
  );

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">{sourceLabel}</span>
      <ul className="flex flex-col gap-1.5">
        {buckets.map((bucket) => {
          const ratio =
            bucket.ratio ??
            (countTotal > 0 && bucket.count !== undefined ? bucket.count / countTotal : undefined);
          const width = ratio === undefined ? 0 : Math.max(0, Math.min(1, ratio)) * 100;
          const value = useDeclared
            ? ratio !== undefined
              ? `${formatRatio(ratio)}${bucket.count === undefined ? '' : ` · ${bucket.count}`}`
              : bucket.count === undefined
                ? MISSING_VALUE
                : String(bucket.count)
            : String(bucket.count ?? 0);
          return (
            <li key={bucket.rating} className="flex items-center gap-2 text-xs">
              <span className="w-6 tabular-nums">{bucket.rating}★</span>
              <span className="h-2 flex-1 overflow-hidden rounded bg-muted">
                <span className="block h-full bg-primary" style={{ width: `${width}%` }} />
              </span>
              <span className="min-w-12 text-right tabular-nums">{value}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
