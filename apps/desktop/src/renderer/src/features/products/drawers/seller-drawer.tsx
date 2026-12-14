import type { ListingSellerSummary } from '@product-scout/contracts';

import { EmptyState } from '../../../components/empty-state';
import { useIpcQuery } from '../../../hooks/use-ipc-query';
import { useT } from '../../../i18n';
import { MISSING_VALUE } from '../format';
import { sellerDisplayName } from '../seller-display';

export interface SellerSelection {
  sellerId: string;
  displayName?: string | undefined;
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
              className="w-full rounded-md border border-border p-3 text-left hover:bg-muted"
              onClick={() => {
                onSelect({ sellerId: seller.id, displayName: name });
              }}
            >
              <span className="block truncate font-medium">{name}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {seller.platform === undefined ? '' : `${seller.platform} · `}
                {seller.shopUrl ?? ''}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function SellerDetailDrawer({ sellerId }: { sellerId: string }) {
  const t = useT();
  const query = useIpcQuery('sellers.get', { sellerId });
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
  const seller = query.data;
  if (seller === undefined) {
    return null;
  }
  const rating = seller.stats?.averageRating ?? seller.rating;
  const reviews = seller.stats?.totalReviewCount ?? seller.reviewCount;
  const listings = seller.stats?.listingCount ?? seller.listingCount;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        {seller.logoUrl === undefined ? null : (
          <img src={seller.logoUrl} alt="" className="size-10 rounded-full object-cover" />
        )}
        <div className="min-w-0">
          <p className="truncate text-lg font-semibold">
            {sellerDisplayName(seller, t('products.seller.unknown'))}
          </p>
          <p className="text-xs text-muted-foreground">{seller.platform}</p>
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
