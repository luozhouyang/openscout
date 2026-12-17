import type { PlatformListing } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';

import { EmptyState } from '../../../components/empty-state';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { ProductsService } from '../../../lib/bindings';
import { useT } from '../../../i18n';
import { MISSING_VALUE } from '../format';
import { sellerDisplayName } from '../seller-display';
import type { SellerSelection } from './seller-drawer';

function groupByPlatform(listings: readonly PlatformListing[]): Map<string, PlatformListing[]> {
  const groups = new Map<string, PlatformListing[]>();
  for (const listing of listings) {
    const current = groups.get(listing.platform);
    if (current === undefined) {
      groups.set(listing.platform, [listing]);
    } else {
      current.push(listing);
    }
  }
  return groups;
}

export function ListingsDrawer({
  productId,
  onSelectSeller,
}: {
  productId: string;
  onSelectSeller: (seller: SellerSelection) => void;
}) {
  const t = useT();
  const query = useBindingQuery(['products', 'get', { id: productId }], () =>
    ProductsService.GetProduct({ id: productId }),
  );
  const data = query.data;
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
  if (data === undefined) {
    return null;
  }
  const listingsData = data.listings ?? [];
  if (listingsData.length === 0) {
    return <EmptyState title={t('products.drawer.listings.empty')} />;
  }
  return (
    <div className="flex flex-col gap-4">
      {[...groupByPlatform(listingsData as unknown as PlatformListing[])].map(
        ([platform, listings]) => (
          <section key={platform} className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">
              {platform} · {t('products.drawer.listings.count', { count: listings.length })}
            </h3>
            <ul className="flex flex-col gap-2">
              {listings.map((listing) => (
                <li key={listing.id} className="rounded-md border border-border p-3">
                  <a
                    href={listing.url}
                    target="_blank"
                    rel="noreferrer"
                    title={listing.title}
                    className="block truncate font-medium underline-offset-3 hover:underline"
                  >
                    {listing.title}
                  </a>
                  <p className="text-xs text-muted-foreground">
                    {listing.price === undefined || listing.currency === undefined
                      ? MISSING_VALUE
                      : `${listing.currency} ${listing.price.toFixed(2)}`}
                  </p>
                  {listing.seller === undefined ? null : (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto justify-start p-0 font-normal"
                      onClick={() => {
                        onSelectSeller({
                          sellerId: listing.seller!.id,
                          displayName: sellerDisplayName(
                            listing.seller!,
                            t('products.seller.unknown'),
                          ),
                        });
                      }}
                    >
                      {sellerDisplayName(listing.seller, t('products.seller.unknown'))}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ),
      )}
    </div>
  );
}
