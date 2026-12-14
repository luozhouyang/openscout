import type { PlatformListing } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { cn } from '@product-scout/ui/lib/utils';
import { useEffect, useId, useState } from 'react';

import { LoadingState } from '../../components/loading-state';
import { SelectField } from '../../components/select-field';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useIpcEvent } from '../../hooks/use-ipc-event';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';

export interface ReviewCollectCardProps {
  productId: string;
  listings: readonly PlatformListing[] | undefined;
  /** The product detail query is still loading its listings. */
  listingsLoading?: boolean;
  /** Drawers stack the listing picker above the action button. */
  layout?: 'inline' | 'stacked';
  /** Called when a review task finishes so the caller can refresh its data. */
  onCollected?: () => void;
}

/**
 * Starts a bounded review collection for one of the product's listings.
 *
 * The control lives in both the Reviews tab and the review summary drawer so a
 * product can be collected without leaving the table. The task itself is
 * capped by the collection service (newest 100 rows); this card only picks the
 * listing and reports progress.
 */
export function ReviewCollectCard({
  productId,
  listings,
  listingsLoading = false,
  layout = 'inline',
  onCollected,
}: ReviewCollectCardProps) {
  const t = useT();
  const generatedId = useId();
  // The card appears in the tab and the drawer; ids must not collide when both
  // are mounted, so every label points at its own select.
  const listingSelectId = `reviews-listing-${generatedId.replaceAll(':', '')}`;
  const [selectedListingId, setSelectedListingId] = useState(listings?.[0]?.id ?? '');
  const [collecting, setCollecting] = useState(false);
  const [taskId, setTaskId] = useState<string | undefined>(undefined);
  const [collectError, setCollectError] = useState<string | undefined>(undefined);

  useEffect(() => {
    setSelectedListingId((current) => {
      if (listings?.some((listing) => listing.id === current) === true) {
        return current;
      }
      return listings?.[0]?.id ?? '';
    });
  }, [listings]);

  // A task may finish while the user stays on the panel/drawer. Settle the
  // button only for this card's task, then let the caller refetch its data.
  useIpcEvent('research.task.updated', (task) => {
    if (task.input.mode !== 'reviews' || task.id !== taskId) {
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
      onCollected?.();
    }
  });

  const collect = (): void => {
    if (selectedListingId === '' || collecting || taskId !== undefined) {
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

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('products.reviews.collect.title')}</CardTitle>
        <CardDescription>{t('products.reviews.collect.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {listingsLoading ? (
          <LoadingState label={t('products.drawer.loading')} rows={1} className="border-0 p-0" />
        ) : listings === undefined || listings.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('products.reviews.noListings')}</p>
        ) : (
          <div
            className={cn(
              'flex gap-2',
              layout === 'stacked' ? 'flex-col items-stretch' : 'flex-wrap items-end',
            )}
          >
            <SelectField
              id={listingSelectId}
              label={t('products.reviews.collect.listing')}
              className={cn('min-w-0', layout === 'stacked' ? 'w-full' : 'flex-1')}
              value={selectedListingId}
              options={listings.map((listing) => ({
                value: listing.id,
                label: `${listing.platform} · ${listing.title}`,
              }))}
              onValueChange={(value) => {
                setSelectedListingId(value);
                setTaskId(undefined);
              }}
            />
            <Button
              type="button"
              className={cn(layout === 'stacked' ? 'w-full' : undefined)}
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
  );
}
