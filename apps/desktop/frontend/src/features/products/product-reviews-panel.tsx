import type {
  PlatformListing,
  ProductReviewItem,
  ProductReviewSummary,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { Star } from 'lucide-react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { ProductsService } from '../../lib/bindings';
import { useT } from '../../i18n';
import { ANALYSIS_WARNING_KEYS } from './analysis/analysis-ui';
import { MISSING_VALUE } from './format';
import { ReviewAnalysisAction } from './review-analysis-action';
import { ReviewAspectsSection } from './review-aspects-section';
import { ReviewCollectCard } from './review-collect-card';
import { ReviewEntryList } from './review-entry-list';
import { ReviewRatingDistribution } from './review-rating-distribution';

export interface ProductReviewsPanelProps {
  productId: string;
  listings: readonly PlatformListing[];
}

/**
 * Ratings and reviews tab.
 *
 * The platform aggregate and the collected sample stay visually separate: the
 * summary is shown even before any review row exists, and the distribution
 * carries a provenance label (platform page vs. collected sample).
 */
export function ProductReviewsPanel({ productId, listings }: ProductReviewsPanelProps) {
  const t = useT();
  const summaryQuery = useBindingQuery(['products', 'getReviewSummary', { productId }], () =>
    ProductsService.GetReviewSummary({ productId }),
  );
  const reviewsQuery = useBindingQuery(
    ['products', 'getReviews', { productId, limit: 50, offset: 0 }],
    () => ProductsService.GetReviews({ productId, limit: 50, offset: 0 }),
  );
  const summary: ProductReviewSummary | undefined = summaryQuery.data as unknown as
    | ProductReviewSummary
    | undefined;
  const reviews = (reviewsQuery.data?.items ?? []) as unknown as readonly ProductReviewItem[];
  // A background aspect pass finishes after the page loaded. Refetch only this
  // tab's query; the rest of the product page stays untouched.
  useWailsEvent('products.reviewAnalysis.updated', () => {
    void summaryQuery.refetch();
  });
  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-medium text-foreground">{t('products.reviews.title')}</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">
            {t('products.reviews.description')}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void summaryQuery.refetch();
            void reviewsQuery.refetch();
          }}
        >
          {t('products.reviews.refresh')}
        </Button>
      </div>

      {summaryQuery.isLoading ? (
        <LoadingState label={t('products.drawer.loading')} rows={2} className="border-0 p-0" />
      ) : summaryQuery.error !== null && summaryQuery.error !== undefined ? (
        <Alert variant="destructive">
          <AlertTitle>{t('products.drawer.error')}</AlertTitle>
          <AlertDescription>
            {redactFailureReason(summaryQuery.error.message) ?? t('products.drawer.error')}
          </AlertDescription>
        </Alert>
      ) : summary === undefined ? (
        <EmptyState
          title={t('products.reviews.insufficient')}
          description={t('products.reviews.insufficientDescription')}
        />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.platformRating')}
              </dt>
              <dd className="flex items-center gap-1 text-lg font-semibold tabular-nums">
                {summary.declaredAverageRating === undefined ? (
                  MISSING_VALUE
                ) : (
                  <>
                    <Star className="size-4 fill-current" aria-hidden="true" />
                    {summary.declaredAverageRating.toFixed(1)}
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.declaredCount')}
              </dt>
              <dd className="text-lg font-semibold tabular-nums">
                {summary.declaredReviewCount === undefined
                  ? MISSING_VALUE
                  : summary.declaredReviewCount}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.sampleRating')}
              </dt>
              <dd className="flex items-center gap-1 text-lg font-semibold tabular-nums">
                {summary.averageRating === undefined ? (
                  MISSING_VALUE
                ) : (
                  <>
                    <Star className="size-4 fill-current" aria-hidden="true" />
                    {summary.averageRating.toFixed(1)}
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.collectedCount')}
              </dt>
              <dd className="text-lg font-semibold tabular-nums">{summary.collectedReviewCount}</dd>
            </div>
          </dl>

          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">{t('products.reviews.distribution')}</h3>
            <ReviewRatingDistribution
              declared={summary.declaredRatingDistribution}
              sample={summary.ratingDistribution}
            />
            <p className="text-xs text-muted-foreground">
              {summary.reviewCoverage === undefined
                ? MISSING_VALUE
                : t('products.reviews.coverage', {
                    percent: Math.round(summary.reviewCoverage * 100),
                  })}
            </p>
          </section>

          <ReviewAnalysisAction
            analysis={summary.analysis}
            onAnalyze={async (retryFailed) => {
              await ProductsService.AnalyzeReviews({ productId, retryFailed });
              await summaryQuery.refetch();
            }}
          />

          <ReviewAspectsSection aspects={summary.aspects} analysis={summary.analysis} />

          {summary.warnings.length === 0 ? null : (
            <Alert>
              <AlertDescription>
                <ul className="list-disc pl-4">
                  {summary.warnings.map((warning) => {
                    const key = ANALYSIS_WARNING_KEYS[warning];
                    return <li key={warning}>{key === undefined ? warning : t(key)}</li>;
                  })}
                </ul>
              </AlertDescription>
            </Alert>
          )}
        </>
      )}

      <ReviewCollectCard
        productId={productId}
        listings={listings}
        onCollected={() => {
          void summaryQuery.refetch();
          void reviewsQuery.refetch();
        }}
      />

      <ReviewEntryList
        reviews={reviews}
        total={reviewsQuery.data?.total}
        isLoading={reviewsQuery.isLoading}
        hasError={reviewsQuery.error !== null && reviewsQuery.error !== undefined}
      />
    </section>
  );
}
