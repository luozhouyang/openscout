import type { PlatformListing, ProductReviewSummary } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Star } from 'lucide-react';
import { useEffect, useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useIpcEvent } from '../../hooks/use-ipc-event';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';
import { ANALYSIS_WARNING_KEYS } from './analysis/analysis-ui';
import { MISSING_VALUE, formatDate } from './format';

export interface ProductReviewsPanelProps {
  productId: string;
  listings: readonly PlatformListing[];
}

/**
 * Ratings and reviews tab.
 *
 * The platform aggregate and the collected sample stay visually separate: the
 * summary is shown even before any review row exists, while the distribution
 * and review text are labelled as a sample of collected rows only.
 */
export function ProductReviewsPanel({ productId, listings }: ProductReviewsPanelProps) {
  const t = useT();
  const summaryQuery = useIpcQuery('products.getReviewSummary', { productId });
  const reviewsQuery = useIpcQuery('products.getReviews', { productId, limit: 50, offset: 0 });
  const [selectedListingId, setSelectedListingId] = useState(listings[0]?.id ?? '');
  const [collecting, setCollecting] = useState(false);
  const [taskId, setTaskId] = useState<string | undefined>(undefined);
  const [collectError, setCollectError] = useState<string | undefined>(undefined);

  // A review task may finish while the user stays on this tab. Refresh only
  // for settled review tasks; progress events would refetch on every chunk.
  useIpcEvent('research.task.updated', (task) => {
    if (task.input.mode !== 'reviews') {
      return;
    }
    if (task.status === 'failed' || task.status === 'cancelled') {
      // Let the user retry from this panel once the task is no longer running.
      if (task.id === taskId) {
        setTaskId(undefined);
      }
      return;
    }
    if (task.status !== 'completed' && task.status !== 'partial') {
      return;
    }
    if (task.id === taskId) {
      setTaskId(undefined);
    }
    void summaryQuery.refetch();
    void reviewsQuery.refetch();
  });

  useEffect(() => {
    if (listings.some((listing) => listing.id === selectedListingId)) {
      return;
    }
    setSelectedListingId(listings[0]?.id ?? '');
  }, [listings, selectedListingId]);

  const collect = (): void => {
    if (selectedListingId === '') {
      return;
    }
    setCollecting(true);
    setCollectError(undefined);
    setTaskId(undefined);
    void (async () => {
      try {
        const task = await invokeIpc('research.collectReviews', {
          productId,
          listingId: selectedListingId,
        });
        setTaskId(task.id);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : undefined;
        setCollectError(redactFailureReason(message) ?? t('products.reviews.collect.error'));
      } finally {
        setCollecting(false);
      }
    })();
  };

  const summary: ProductReviewSummary | undefined = summaryQuery.data;
  const reviews = reviewsQuery.data?.items ?? [];
  const totalRated =
    summary?.ratingDistribution.reduce((sum, bucket) => sum + bucket.count, 0) ?? 0;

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
        <p className="text-sm text-muted-foreground">{t('products.drawer.loading')}</p>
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
            {summary.ratingDistribution.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('products.reviews.noDistribution')}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {summary.ratingDistribution.map((bucket) => (
                  <li key={bucket.rating} className="flex items-center gap-2 text-xs">
                    <span className="w-6 tabular-nums">{bucket.rating}★</span>
                    <span className="h-2 flex-1 overflow-hidden rounded bg-muted">
                      <span
                        className="block h-full bg-primary"
                        style={{
                          width: `${totalRated === 0 ? 0 : (bucket.count / totalRated) * 100}%`,
                        }}
                      />
                    </span>
                    <span className="w-8 text-right tabular-nums">{bucket.count}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">
              {summary.reviewCoverage === undefined
                ? MISSING_VALUE
                : t('products.reviews.coverage', {
                    percent: Math.round(summary.reviewCoverage * 100),
                  })}
            </p>
          </section>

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

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.reviews.collect.title')}</CardTitle>
          <CardDescription>{t('products.reviews.collect.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {listings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('products.reviews.noListings')}</p>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <label className="text-xs text-muted-foreground" htmlFor="reviews-listing">
                  {t('products.reviews.collect.listing')}
                </label>
                <select
                  id="reviews-listing"
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
                  value={selectedListingId}
                  onChange={(event) => {
                    setSelectedListingId(event.target.value);
                    setTaskId(undefined);
                  }}
                >
                  {listings.map((listing) => (
                    <option key={listing.id} value={listing.id}>
                      {listing.platform} · {listing.title}
                    </option>
                  ))}
                </select>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={collecting || taskId !== undefined}
                onClick={collect}
              >
                {collecting
                  ? t('products.reviews.collect.starting')
                  : t('products.reviews.collect.start')}
              </Button>
            </div>
          )}

          {taskId === undefined ? null : (
            <p role="status" className="text-sm text-muted-foreground">
              {t('products.reviews.collect.started', { id: taskId })}
            </p>
          )}
          {collectError === undefined ? null : (
            <Alert variant="destructive">
              <AlertTitle>{t('products.reviews.collect.error')}</AlertTitle>
              <AlertDescription>{collectError}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-medium">{t('products.reviews.list.title')}</h3>
          {reviewsQuery.data === undefined || reviewsQuery.data.total <= reviews.length ? null : (
            <span className="text-xs text-muted-foreground">
              {t('products.reviews.list.count', {
                shown: reviews.length,
                total: reviewsQuery.data.total,
              })}
            </span>
          )}
        </div>
        {reviewsQuery.isLoading ? (
          <p className="text-sm text-muted-foreground">{t('products.reviews.list.loading')}</p>
        ) : reviewsQuery.error !== null && reviewsQuery.error !== undefined ? (
          <p role="alert" className="text-sm text-destructive">
            {t('products.reviews.list.error')}
          </p>
        ) : reviews.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('products.reviews.list.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {reviews.map((review) => (
              <li key={review.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1 font-medium text-foreground">
                    <Star className="size-3 fill-current" aria-hidden="true" />
                    {review.rating.toFixed(0)}
                  </span>
                  <span>{formatDate(review.createdAt)}</span>
                  <a
                    className="underline-offset-3 hover:underline"
                    href={review.listingUrl}
                    target="_blank"
                    rel="noreferrer"
                    title={review.listingTitle}
                  >
                    {review.platform}
                  </a>
                </div>
                <p className="mt-2 text-sm whitespace-pre-wrap break-words">{review.content}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
