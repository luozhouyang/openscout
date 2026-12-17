import type {
  ListingSellerSummary,
  ListingsListInput,
  ListingsListResult,
  PlatformListing,
} from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { ExternalLink, PackageSearch } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { EntityDrawer, type EntityDrawerTarget } from '../features/products/entity-drawer';
import { sellerDisplayName } from '../features/products/seller-display';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';
import { ListingsService, PlatformsService } from '../lib/bindings';

/** First page size; the header states how many of the total are shown. */
const PAGE_SIZE = 100;
const ALL_PLATFORMS = 'all';

function formatPrice(listing: PlatformListing, fallback: string): string {
  if (listing.price === undefined) {
    return fallback;
  }
  const amount = listing.price.toFixed(2);
  return listing.currency === undefined ? amount : `${listing.currency} ${amount}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function errorText(error: Error | null | undefined, fallback: string): string {
  const message = error?.message?.trim();
  return message === undefined || message.length === 0 ? fallback : message;
}

function platformLabel(
  platforms: readonly { id: string; displayName: string }[],
  id: string,
): string {
  return platforms.find((platform) => platform.id === id)?.displayName ?? id;
}

/**
 * Seller cell: the joined seller name opens the seller drawer. Without a joined
 * seller the cell shows the "not available" label; the raw internal seller id is
 * never rendered as a label.
 */
function SellerCell({
  listing,
  onOpen,
}: {
  listing: PlatformListing;
  onOpen: (seller: ListingSellerSummary) => void;
}) {
  const t = useT();
  if (listing.seller === undefined) {
    return <span>{t('listings.common.notAvailable')}</span>;
  }
  const seller = listing.seller;
  const name = sellerDisplayName(seller, t('products.seller.unknown'));
  return (
    <Button
      type="button"
      variant="link"
      size="sm"
      className="h-auto max-w-full justify-start truncate p-0 font-normal"
      title={name}
      aria-label={t('products.drawer.seller.openAria', { name })}
      onClick={() => {
        onOpen(seller);
      }}
    >
      {name}
    </Button>
  );
}

/**
 * Collected-listings page.
 *
 * It renders exactly the rows persisted by the collection pipeline (extension
 * quick adds and desktop collection runs share `platform_listings`); it never
 * invents sample products. Filters and the search run in the main process so
 * the total stays correct beyond the first page.
 */
export function ListingsPage() {
  const t = useT();
  const [platform, setPlatform] = useState<string>(ALL_PLATFORMS);
  const [draftQuery, setDraftQuery] = useState('');
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

  const platformsQuery = useBindingQuery(['platforms', 'list'], () =>
    PlatformsService.ListPlatforms(),
  );
  const filters: ListingsListInput = {
    limit: PAGE_SIZE,
    ...(platform === ALL_PLATFORMS ? {} : { platform }),
    ...(query === undefined ? {} : { query }),
  };
  const listQuery = useBindingQuery(['listings', 'list', filters], () =>
    ListingsService.List(filters as Parameters<typeof ListingsService.List>[0]),
  );
  const result = listQuery.data as ListingsListResult | undefined;
  const items = result?.items ?? [];
  const total = result?.total ?? 0;

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = draftQuery.trim();
    setQuery(trimmed.length === 0 ? undefined : trimmed);
  };

  return (
    <PageShell>
      <PageHeader
        title={t('listings.title')}
        description={t('listings.description')}
        actions={
          <>
            <a
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              href="#/settings/extension"
            >
              {t('listings.extensionSettings')}
            </a>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void listQuery.refetch();
              }}
            >
              {t('listings.filters.refresh')}
            </Button>
          </>
        }
      />

      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={submitSearch}
        role="search"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="listings-platform">{t('listings.filters.platform')}</Label>
          <Select
            value={platform}
            onValueChange={(value) => {
              setPlatform(value ?? ALL_PLATFORMS);
            }}
          >
            <SelectTrigger
              id="listings-platform"
              className="w-44"
              aria-label={t('listings.filters.platform')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_PLATFORMS}>{t('listings.filters.allPlatforms')}</SelectItem>
              {(platformsQuery.data ?? []).map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-1 flex-col gap-1.5">
          <Label htmlFor="listings-search">{t('listings.filters.search')}</Label>
          <Input
            id="listings-search"
            value={draftQuery}
            placeholder={t('listings.filters.searchPlaceholder')}
            onChange={(event) => {
              setDraftQuery(event.target.value);
            }}
          />
        </div>
        <Button type="submit" variant="secondary">
          {t('listings.filters.apply')}
        </Button>
      </form>

      {result === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          {total > items.length
            ? t('listings.countLimited', { count: total, shown: items.length })
            : t('listings.count', { count: total })}
        </p>
      )}

      {listQuery.isLoading && result === undefined ? (
        <LoadingState label={t('listings.load.loading')} rows={6} />
      ) : listQuery.error !== null ? (
        <EmptyState
          title={t('listings.load.error.title')}
          description={errorText(listQuery.error, t('listings.load.error.fallback'))}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void listQuery.refetch();
              }}
            >
              {t('listings.load.retry')}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        platform !== ALL_PLATFORMS || query !== undefined ? (
          <EmptyState
            title={t('listings.load.empty.filteredTitle')}
            description={t('listings.load.empty.filteredDescription')}
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setPlatform(ALL_PLATFORMS);
                  setDraftQuery('');
                  setQuery(undefined);
                }}
              >
                {t('listings.load.empty.clearFilters')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={PackageSearch}
            title={t('listings.load.empty.title')}
            description={t('listings.load.empty.description')}
            action={
              <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/collection">
                {t('listings.load.empty.action')}
              </a>
            }
          />
        )
      ) : (
        <div className="shrink-0 overflow-hidden rounded-lg border border-border">
          <Table aria-label={t('listings.table.label')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('listings.table.title')}</TableHead>
                <TableHead>{t('listings.table.platform')}</TableHead>
                <TableHead>{t('listings.table.price')}</TableHead>
                <TableHead>{t('listings.table.seller')}</TableHead>
                <TableHead>{t('listings.table.lastSeenAt')}</TableHead>
                <TableHead>{t('listings.table.open')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((listing) => (
                <TableRow key={listing.id}>
                  <TableCell className="max-w-[28rem]">
                    <a
                      className="block max-w-[28rem] truncate font-medium underline-offset-3 hover:underline"
                      href={listing.url}
                      target="_blank"
                      rel="noreferrer"
                      title={listing.title}
                    >
                      {listing.title}
                    </a>
                    <p className="truncate text-xs text-muted-foreground">{listing.externalId}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {platformLabel(platformsQuery.data ?? [], listing.platform)}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {formatPrice(listing, t('listings.common.notAvailable'))}
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-xs">
                    <SellerCell
                      listing={listing}
                      onOpen={(seller) => {
                        setDrawerTarget({
                          kind: 'seller',
                          sellerId: seller.id,
                          displayName: sellerDisplayName(seller, t('products.seller.unknown')),
                        });
                      }}
                    />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                    {formatDate(listing.lastSeenAt)}
                  </TableCell>
                  <TableCell>
                    <a
                      className="inline-flex items-center gap-1 text-sm underline-offset-3 hover:underline"
                      href={listing.url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`${t('listings.table.open')} ${listing.title}`}
                    >
                      <ExternalLink aria-hidden="true" className="size-3.5" />
                      {t('listings.table.open')}
                    </a>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <EntityDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
    </PageShell>
  );
}
