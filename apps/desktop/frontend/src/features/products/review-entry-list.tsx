import type { ProductReviewItem } from '@openscout/contracts';
import { Star } from 'lucide-react';

import { LoadingState } from '../../components/loading-state';
import { useT } from '../../i18n';
import { formatDate } from './format';

export interface ReviewEntryListProps {
  reviews: readonly ProductReviewItem[];
  total: number | undefined;
  isLoading: boolean;
  hasError: boolean;
}

/** Paginated persisted review rows shown on the Reviews tab and listing drawer. */
export function ReviewEntryList({ reviews, total, isLoading, hasError }: ReviewEntryListProps) {
  const t = useT();

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{t('products.reviews.list.title')}</h3>
        {total === undefined || total <= reviews.length ? null : (
          <span className="text-xs text-muted-foreground">
            {t('products.reviews.list.count', {
              shown: reviews.length,
              total,
            })}
          </span>
        )}
      </div>
      {isLoading ? (
        <LoadingState
          label={t('products.reviews.list.loading')}
          rows={2}
          className="border-0 p-0"
        />
      ) : hasError ? (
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
                  {review.platformId}
                </a>
              </div>
              <p className="mt-2 text-sm whitespace-pre-wrap break-words">{review.content}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
