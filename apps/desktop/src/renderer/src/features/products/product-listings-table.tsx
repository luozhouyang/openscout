import type { ListingSellerSummary, PlatformListing } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';
import { MISSING_VALUE, formatDate } from './format';
import { sellerDisplayName } from './seller-display';

function formatListingPrice(listing: PlatformListing): string {
  if (listing.price === undefined) {
    return MISSING_VALUE;
  }
  const amount = listing.price.toFixed(2);
  return listing.currency === undefined ? amount : `${listing.currency} ${amount}`;
}

export interface ProductListingsTableProps {
  productId: string;
  listings: readonly PlatformListing[];
  /** Called after a successful detach so the parent refetches the product. */
  onChanged?: (() => void) | undefined;
  onOpenSeller?: ((seller: ListingSellerSummary) => void) | undefined;
}

/**
 * The product's own listings.
 *
 * "Detach" calls `products.split`, which moves the listing onto a new
 * provisional product. A listing that is already attached stays listed until
 * the refetched product no longer contains it.
 */
export function ProductListingsTable({
  productId,
  listings,
  onChanged,
  onOpenSeller,
}: ProductListingsTableProps) {
  const t = useT();
  const [splittingId, setSplittingId] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const split = (listing: PlatformListing): void => {
    setSplittingId(listing.id);
    setError(undefined);
    void (async () => {
      try {
        await invokeIpc('products.split', { productId, listingId: listing.id });
        onChanged?.();
      } catch (cause) {
        const message =
          cause instanceof Error ? cause.message : t('products.detail.listings.splitError');
        setError(redactFailureReason(message) ?? t('products.detail.listings.splitError'));
      } finally {
        setSplittingId(undefined);
      }
    })();
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium text-foreground">
          {t('products.detail.overview.listings.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('products.detail.overview.listings.description')}
        </p>
      </div>

      {error === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('products.detail.listings.splitError')}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {listings.length === 0 ? (
        <EmptyState title={t('products.detail.overview.listings.empty')} />
      ) : (
        <div className="shrink-0 overflow-hidden rounded-lg border border-border">
          <Table aria-label={t('products.detail.overview.listings.title')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('products.detail.listings.columns.title')}</TableHead>
                <TableHead>{t('products.detail.listings.columns.platform')}</TableHead>
                <TableHead>{t('products.detail.listings.columns.price')}</TableHead>
                <TableHead>{t('products.detail.listings.columns.seller')}</TableHead>
                <TableHead>{t('products.detail.listings.columns.lastSeen')}</TableHead>
                <TableHead>{t('products.detail.listings.columns.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listings.map((listing) => (
                <TableRow key={listing.id}>
                  <TableCell className="max-w-72">
                    <a
                      className="block max-w-72 truncate underline underline-offset-3"
                      href={listing.url}
                      target="_blank"
                      rel="noreferrer"
                      title={listing.title}
                    >
                      {listing.title}
                    </a>
                  </TableCell>
                  <TableCell>{listing.platform}</TableCell>
                  <TableCell className="tabular-nums">{formatListingPrice(listing)}</TableCell>
                  <TableCell className="max-w-40">
                    {listing.seller === undefined ? (
                      MISSING_VALUE
                    ) : (
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto max-w-full justify-start p-0 font-normal"
                        title={sellerDisplayName(listing.seller, t('products.seller.unknown'))}
                        onClick={() => {
                          onOpenSeller?.(listing.seller!);
                        }}
                      >
                        <span className="truncate">
                          {sellerDisplayName(listing.seller, t('products.seller.unknown'))}
                        </span>
                      </Button>
                    )}
                  </TableCell>
                  <TableCell>{formatDate(listing.lastSeenAt)}</TableCell>
                  <TableCell>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={t('products.detail.listings.splitAria', { title: listing.title })}
                      disabled={splittingId === listing.id}
                      onClick={() => {
                        split(listing);
                      }}
                    >
                      {splittingId === listing.id
                        ? t('products.detail.listings.splitting')
                        : t('products.detail.listings.split')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
