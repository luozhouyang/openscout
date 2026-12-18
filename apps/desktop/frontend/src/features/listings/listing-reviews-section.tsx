import type { ProductReviewItem, ProductReviewSummary } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { LoaderCircle, Star } from 'lucide-react';
import { useState } from 'react';

import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { useT } from '../../i18n';
import { ListingsService, ResearchService } from '../../lib/bindings';
import { MISSING_VALUE } from '../products/format';
import { ReviewAnalysisAction } from '../products/review-analysis-action';
import { ReviewAspectsSection } from '../products/review-aspects-section';
import { ReviewEntryList } from '../products/review-entry-list';
import { ReviewRatingDistribution } from '../products/review-rating-distribution';

export interface ListingReviewsSectionProps {
  listingId: string;
}

/**
 * Listing-scoped ratings and reviews inside the detail drawer.
 *
 * Works for listings that are not attached to a Product yet, so collection is
 * started through the listing-scoped ResearchService entry point.
 */
export function ListingReviewsSection({ listingId }: ListingReviewsSectionProps) {
  const t = useT();
  const summaryQuery = useBindingQuery(['listings', 'reviewSummary', { listingId }], () =>
    ListingsService.GetReviewSummary({ listingId }),
  );
  const reviewsQuery = useBindingQuery(
    ['listings', 'reviews', { listingId, limit: 50, offset: 0 }],
    () => ListingsService.ListReviews({ listingId, limit: 50, offset: 0 }),
  );
  const summary = summaryQuery.data as unknown as ProductReviewSummary | undefined;
  const reviews = (reviewsQuery.data?.items ?? []) as unknown as readonly ProductReviewItem[];
  const [collecting, setCollecting] = useState(false);
  const [taskId, setTaskId] = useState<string | undefined>(undefined);
  const [collectError, setCollectError] = useState<string | undefined>(undefined);

  const refresh = (): void => {
    void summaryQuery.refetch();
    void reviewsQuery.refetch();
  };

  useWailsEvent('research.task.updated', (task) => {
    if (task.input?.mode !== 'reviews' || task.id !== taskId) {
      return;
    }
    if (task.status === 'failed' || task.status === 'cancelled') {
      setTaskId(undefined);
      if (task.status === 'failed') {
        setCollectError(t('products.reviews.collect.failed'));
      }
      return;
    }
    if (task.status === 'completed' || task.status === 'partial') {
      setTaskId(undefined);
      refresh();
    }
  });

  useWailsEvent('products.reviewAnalysis.updated', () => {
    void summaryQuery.refetch();
  });

  const collect = (): void => {
    if (collecting || taskId !== undefined) {
      return;
    }
    setCollecting(true);
    setCollectError(undefined);
    setTaskId(undefined);
    void (async () => {
      try {
        const task = await ResearchService.CollectListingReviews({ listingId });
        setTaskId(task.id);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : undefined;
        setCollectError(redactFailureReason(message) ?? t('products.reviews.collect.error'));
      } finally {
        setCollecting(false);
      }
    })();
  };

  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('products.reviews.title')}</h3>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={collecting || taskId !== undefined}
          onClick={collect}
        >
          {collecting ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden="true" />
          ) : null}
          {collecting
            ? t('products.reviews.collect.starting')
            : t('products.reviews.collect.start')}
        </Button>
      </div>

      {taskId === undefined ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {t('products.reviews.collect.started', { id: taskId })}
        </p>
      )}
      {collectError === undefined ? null : (
        <Alert variant="destructive">
          <AlertTitle>{t('products.reviews.collect.error')}</AlertTitle>
          <AlertDescription>{collectError}</AlertDescription>
        </Alert>
      )}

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
        <p className="text-sm text-muted-foreground">{t('products.reviews.insufficient')}</p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.platformRating')}
              </dt>
              <dd className="flex items-center gap-1 text-base font-semibold tabular-nums">
                {summary.declaredAverageRating === undefined ? (
                  MISSING_VALUE
                ) : (
                  <>
                    <Star className="size-3.5 fill-current" aria-hidden="true" />
                    {summary.declaredAverageRating.toFixed(1)}
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.declaredCount')}
              </dt>
              <dd className="text-base font-semibold tabular-nums">
                {summary.declaredReviewCount === undefined
                  ? MISSING_VALUE
                  : summary.declaredReviewCount}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.sampleRating')}
              </dt>
              <dd className="flex items-center gap-1 text-base font-semibold tabular-nums">
                {summary.averageRating === undefined ? (
                  MISSING_VALUE
                ) : (
                  <>
                    <Star className="size-3.5 fill-current" aria-hidden="true" />
                    {summary.averageRating.toFixed(1)}
                  </>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t('products.reviews.collectedCount')}
              </dt>
              <dd className="text-base font-semibold tabular-nums">
                {summary.collectedReviewCount}
              </dd>
            </div>
          </dl>

          <section className="flex flex-col gap-2">
            <h4 className="text-xs font-medium text-muted-foreground">
              {t('products.reviews.distribution')}
            </h4>
            <ReviewRatingDistribution
              declared={summary.declaredRatingDistribution}
              sample={summary.ratingDistribution}
            />
          </section>

          <ReviewAnalysisAction
            analysis={summary.analysis}
            onAnalyze={async (retryFailed) => {
              await ListingsService.AnalyzeReviews({ listingId, retryFailed });
              refresh();
            }}
          />

          <ReviewAspectsSection aspects={summary.aspects} analysis={summary.analysis} />
        </>
      )}

      <ReviewEntryList
        reviews={reviews}
        total={reviewsQuery.data?.total}
        isLoading={reviewsQuery.isLoading}
        hasError={reviewsQuery.error !== null && reviewsQuery.error !== undefined}
      />
    </section>
  );
}
