import type { ListingSellerSummary, SellerDetail } from '@openscout/contracts';
import { Store } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { SellersService } from '../../../lib/bindings';
import { useT } from '../../../i18n';
import { MISSING_VALUE } from '../format';
import { sellerDisplayName } from '../seller-display';

export interface SellerSelection {
  sellerId: string;
  displayName?: string | undefined;
}

/** Seller logo with a neutral fallback for missing or broken remote images. */
function SellerAvatar({ url }: { url: string | undefined }) {
  const [failed, setFailed] = useState(false);

  if (url === undefined || failed) {
    return (
      <span
        className="flex size-10 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <Store className="size-4" />
      </span>
    );
  }

  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className="size-10 shrink-0 rounded-full border border-border object-cover"
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

export function SellerListDrawer({
  sellers,
  onSelect,
}: {
  sellers: readonly ListingSellerSummary[];
  onSelect: (seller: SellerSelection) => void;
}) {
  const t = useT();
  if (sellers.length === 0) {
    return <EmptyState title={t('products.drawer.sellers.empty')} />;
  }
  return (
    <ul className="flex flex-col gap-2">
      {sellers.map((seller) => {
        const name = sellerDisplayName(seller, t('products.seller.unknown'));
        return (
          <li key={seller.id}>
            <button
              type="button"
              className="w-full cursor-pointer rounded-md border border-border p-3 text-left transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              onClick={() => {
                onSelect({ sellerId: seller.id, displayName: name });
              }}
            >
              <span className="block truncate font-medium">{name}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {seller.platformId === undefined ? '' : `${seller.platformId} · `}
                {seller.shopUrl ?? ''}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Reviews/Listings count precedence: the platform-declared snapshot wins;
 * otherwise the locally derived stat is shown only when it is positive;
 * otherwise the value is missing.
 *
 * `statsForSeller` always returns `totalReviewCount`/`listingCount` as numbers
 * (0 when no local rows), so a bare `stats.totalReviewCount ?? reviewCount`
 * would render a fabricated 0 instead of the platform-declared count.
 */
function displayCount(declared: number | undefined, local: number | undefined): number | undefined {
  if (declared !== undefined) {
    return declared;
  }
  return local !== undefined && local > 0 ? local : undefined;
}

export function SellerDetailDrawer({ sellerId }: { sellerId: string }) {
  const t = useT();
  const query = useBindingQuery(['sellers', 'get', { sellerId }], () =>
    SellersService.Get({ sellerId }),
  );
  if (query.isLoading) {
    return <p className="text-sm text-muted-foreground">{t('products.drawer.loading')}</p>;
  }
  if (query.error !== null && query.error !== undefined) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {t('products.drawer.error')}
      </p>
    );
  }
  const seller = query.data as unknown as SellerDetail | undefined;
  if (seller === undefined) {
    return null;
  }
  const rating = seller.stats?.averageRating ?? seller.rating;
  const reviews = displayCount(seller.reviewCount, seller.stats?.totalReviewCount);
  const listings = displayCount(seller.listingCount, seller.stats?.listingCount);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <SellerAvatar url={seller.logoUrl} />
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold">
            {sellerDisplayName(seller, t('products.seller.unknown'))}
          </p>
          <p className="text-xs text-muted-foreground">{seller.platformId}</p>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.rating')}</dt>
          <dd className="tabular-nums">
            {rating === undefined ? MISSING_VALUE : rating.toFixed(1)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.reviews')}</dt>
          <dd className="tabular-nums">{reviews ?? MISSING_VALUE}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.listings')}</dt>
          <dd className="tabular-nums">{listings ?? MISSING_VALUE}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.followers')}</dt>
          <dd className="tabular-nums">{seller.followerCount ?? MISSING_VALUE}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.location')}</dt>
          <dd>{seller.location ?? seller.country ?? MISSING_VALUE}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.currency')}</dt>
          <dd>{seller.currency ?? MISSING_VALUE}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t('products.drawer.seller.joined')}</dt>
          <dd className="tabular-nums">{seller.joinedYear ?? MISSING_VALUE}</dd>
        </div>
      </dl>
      {seller.shopUrl === undefined ? null : (
        <a
          className="text-sm text-primary underline-offset-4 hover:underline"
          href={seller.shopUrl}
          target="_blank"
          rel="noreferrer"
        >
          {t('products.drawer.seller.openShop')}
        </a>
      )}
    </div>
  );
}
