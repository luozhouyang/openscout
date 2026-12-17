import type { PlatformListing, ProductReviewSummary } from '@openscout/contracts';
import { Alert, AlertDescription } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';

import { EmptyState } from '../../../components/empty-state';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useWailsEvent } from '../../../hooks/use-wails-event';
import { ProductsService } from '../../../lib/bindings';
import { useT } from '../../../i18n';
import { EvidenceButton } from '../../evidence/evidence-button';
import { ANALYSIS_WARNING_KEYS } from '../analysis/analysis-ui';
import { MISSING_VALUE } from '../format';
import { ReviewAspectsSection } from '../review-aspects-section';
import { ReviewCollectCard } from '../review-collect-card';

const SENTIMENT_KEY: Record<string, string> = {
  positive: 'products.drawer.reviews.sentiment.positive',
  negative: 'products.drawer.reviews.sentiment.negative',
  neutral: 'products.drawer.reviews.sentiment.neutral',
  mixed: 'products.drawer.reviews.sentiment.mixed',
};

export function ReviewSummaryDrawer({ productId }: { productId: string }) {
  const t = useT();
  const query = useBindingQuery(['products', 'getReviewSummary', { productId }], () =>
    ProductsService.GetReviewSummary({ productId }),
  );
  // The drawer can start a collection without leaving the table, so it needs
  // the product's listings; this query is shared with the detail page cache.
  const detailQuery = useBindingQuery(['products', 'get', { id: productId }], () =>
    ProductsService.GetProduct({ id: productId }),
  );
  useWailsEvent('products.reviewAnalysis.updated', () => {
    void query.refetch();
  });

  const listings = detailQuery.data?.listings as unknown as readonly PlatformListing[] | undefined;
  const collector = (
    <ReviewCollectCard
      productId={productId}
      listings={listings}
      listingsLoading={detailQuery.isLoading}
      layout="stacked"
      onCollected={() => {
        void query.refetch();
      }}
    />
  );

  if (query.isLoading) {
    return (
      <div className="flex flex-col gap-5">
        {collector}
        <p className="text-sm text-muted-foreground">{t('products.drawer.loading')}</p>
      </div>
    );
  }
  if (query.error !== null && query.error !== undefined) {
    return (
      <div className="flex flex-col gap-5">
        {collector}
        <p role="alert" className="text-sm text-destructive">
          {t('products.drawer.error')}
        </p>
      </div>
    );
  }
  const data = query.data as unknown as ProductReviewSummary | undefined;
  if (data === undefined) {
    return (
      <div className="flex flex-col gap-5">
        {collector}
        <p className="text-sm text-muted-foreground">{t('products.drawer.loading')}</p>
      </div>
    );
  }
  if (
    data.status === 'insufficient_data' &&
    data.declaredAverageRating === undefined &&
    data.declaredReviewCount === undefined
  ) {
    return (
      <div className="flex flex-col gap-5">
        {collector}
        <EmptyState
          title={t('products.drawer.reviews.empty.title')}
          description={t('products.drawer.reviews.empty.description')}
        />
      </div>
    );
  }

  const totalRated = data.ratingDistribution.reduce((sum, bucket) => sum + bucket.count, 0);
  const coverage =
    data.reviewCoverage === undefined ? MISSING_VALUE : `${Math.round(data.reviewCoverage * 100)}%`;

  return (
    <div className="flex flex-col gap-5">
      {collector}
      <dl className="grid grid-cols-2 gap-3">
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.reviews.platformRating')}</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {data.declaredAverageRating === undefined
              ? MISSING_VALUE
              : data.declaredAverageRating.toFixed(1)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.reviews.average')}</dt>
          <dd className="text-lg font-semibold tabular-nums">
            {data.averageRating === undefined ? MISSING_VALUE : data.averageRating.toFixed(1)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            {t('products.drawer.reviews.collected')}
          </dt>
          <dd className="text-lg font-semibold tabular-nums">{data.collectedReviewCount}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.reviews.declared')}</dt>
          <dd className="tabular-nums">
            {data.declaredReviewCount === undefined ? MISSING_VALUE : data.declaredReviewCount}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.reviews.coverage')}</dt>
          <dd className="tabular-nums">{coverage}</dd>
        </div>
      </dl>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('products.drawer.reviews.distribution')}</h3>
        {data.ratingDistribution.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('products.drawer.reviews.noRatings')}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {data.ratingDistribution.map((bucket) => (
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
      </section>

      <ReviewAspectsSection aspects={data.aspects} analysis={data.analysis} />

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t('products.drawer.reviews.themes')}</h3>
        {data.themes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('products.drawer.reviews.noThemes')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {data.themes.map((theme, index) => (
              <li
                key={`${theme.name}:${theme.sentiment}:${index}`}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2"
              >
                <Badge variant="outline">
                  {theme.name} · {t(SENTIMENT_KEY[theme.sentiment] ?? theme.sentiment)} ·{' '}
                  {theme.count}
                </Badge>
                {theme.evidenceIds.length > 0 ? (
                  <EvidenceButton
                    items={theme.evidenceIds.map((evidenceId, evidenceIndex) => ({
                      evidenceId,
                      context: t('products.drawer.reviews.evidenceIndexed', {
                        index: evidenceIndex + 1,
                      }),
                    }))}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.warnings.length === 0 ? null : (
        <Alert>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {data.warnings.map((warning) => {
                const key = ANALYSIS_WARNING_KEYS[warning];
                return <li key={warning}>{key === undefined ? warning : t(key)}</li>;
              })}
            </ul>
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
