import type {
  ListingPlatformOption,
  ListingSellerSummary,
  ListingsListInput,
  ListingsListResult,
  ProductListing,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Checkbox } from '@openscout/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';
import { Separator } from '@openscout/ui/components/separator';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { Browser } from '@wailsio/runtime';
import { CircleAlert, ExternalLink, ImageOff, PackageSearch, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { formatListingDate, formatListingPrice } from '../features/listings/format';
import { ListingDetailDrawer } from '../features/listings/listing-detail-drawer';
import { EntityDrawer, type EntityDrawerTarget } from '../features/products/entity-drawer';
import { sellerDisplayName } from '../features/products/seller-display';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';
import { ListingsService } from '../lib/bindings';

/** First page size; the header states how many of the total are shown. */
const PAGE_SIZE = 100;
const ALL_PLATFORMS = 'all';
const MAX_TITLE_LENGTH = 80;

function truncateTitle(title: string): string {
  const chars = Array.from(title.trim());
  if (chars.length <= MAX_TITLE_LENGTH) {
    return chars.join('');
  }
  return chars.slice(0, MAX_TITLE_LENGTH - 1).join('') + '…';
}

function errorText(error: Error | null | undefined, fallback: string): string {
  const message = error?.message?.trim();
  return message === undefined || message.length === 0 ? fallback : message;
}

function platformLabel(platforms: readonly ListingPlatformOption[], id: string): string {
  return platforms.find((platform) => platform.id === id)?.displayName ?? id;
}

/** One compact listing thumbnail with a neutral placeholder for missing/broken URLs. */
function ListingThumbnail({ url }: { url: string | undefined }) {
  const [failed, setFailed] = useState(false);

  if (url === undefined || failed) {
    return (
      <span
        className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <ImageOff className="size-4" />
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
      className="size-10 shrink-0 rounded-md border border-border object-cover"
      onError={() => {
        setFailed(true);
      }}
    />
  );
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
  listing: ProductListing;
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
 * Collected-listings panel.
 *
 * It renders exactly the rows persisted by the collection pipeline (extension
 * quick adds and desktop collection runs share `product_listings`); it never
 * invents sample products. Filters and the search run in the main process so
 * the total stays correct beyond the first page.
 */
export function ListingsPanel() {
  const t = useT();
  const [platform, setPlatform] = useState<string>(ALL_PLATFORMS);
  const [draftQuery, setDraftQuery] = useState('');
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);
  const [selectedListing, setSelectedListing] = useState<ProductListing | null>(null);

  const platformsQuery = useBindingQuery(['listings', 'platforms'], () =>
    ListingsService.ListPlatforms(),
  );
  const platformOptions = (platformsQuery.data ?? []) as ListingPlatformOption[];
  const platformItems = [
    { value: ALL_PLATFORMS, label: t('listings.filters.allPlatforms') },
    ...platformOptions.map((option) => ({
      value: option.id,
      label: `${option.displayName} (${option.count})`,
    })),
  ];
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

  // Drop selections that disappeared after a refresh/filter so the bulk
  // action never targets rows the user can no longer see.
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) {
        return current;
      }
      const visible = new Set(items.map((item) => item.id));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [items]);

  const selectedItems = items.filter((item) => selectedIds.has(item.id));
  const allSelected = items.length > 0 && selectedItems.length === items.length;
  const someSelected = selectedItems.length > 0;

  const toggleRow = (id: string): void => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleAll = (checked: boolean): void => {
    setSelectedIds(checked ? new Set(items.map((item) => item.id)) : new Set());
  };

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmed = draftQuery.trim();
    setQuery(trimmed.length === 0 ? undefined : trimmed);
    setSelectedIds(new Set());
  };

  const deleteRequested = async (): Promise<void> => {
    if (selectedIds.size === 0) {
      return;
    }
    setDeleting(true);
    setDeleteError(undefined);
    try {
      await ListingsService.Delete({
        ids: [...selectedIds],
      } as Parameters<typeof ListingsService.Delete>[0]);
      if (selectedListing !== null && selectedIds.has(selectedListing.id)) {
        setSelectedListing(null);
      }
      setSelectedIds(new Set());
    } catch (caught) {
      setDeleteError(
        caught instanceof Error && caught.message.trim().length > 0
          ? caught.message
          : t('listings.delete.errorFallback'),
      );
    } finally {
      setDeleting(false);
      setDeleteOpen(false);
      void listQuery.refetch();
      void platformsQuery.refetch();
    }
  };

  const deleteDescription =
    selectedItems.length === 1 && selectedItems[0] !== undefined
      ? t('listings.delete.descriptionOne', { name: truncateTitle(selectedItems[0].title) })
      : t('listings.delete.descriptionMany', { count: selectedIds.size });

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={submitSearch}
        role="search"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="listings-platform">{t('listings.filters.platform')}</Label>
          <Select
            items={platformItems}
            value={platform}
            onValueChange={(value) => {
              setPlatform(value ?? ALL_PLATFORMS);
              setSelectedIds(new Set());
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
              {platformItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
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
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void listQuery.refetch();
            void platformsQuery.refetch();
          }}
        >
          {t('listings.filters.refresh')}
        </Button>
      </form>

      {deleteError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('listings.delete.errorTitle')}</AlertTitle>
          <AlertDescription>{deleteError}</AlertDescription>
        </Alert>
      )}

      {someSelected ? (
        <div
          role="toolbar"
          aria-label={t('listings.selection.toolbar')}
          className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2"
        >
          <span className="text-xs font-medium text-foreground">
            {t('listings.selection.count', { count: selectedIds.size })}
          </span>
          <Separator orientation="vertical" className="mx-0.5 h-4 self-center" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={deleting}
            onClick={() => setSelectedIds(new Set())}
          >
            {t('listings.selection.clear')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="ml-auto"
            disabled={deleting}
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2 data-icon="inline-start" aria-hidden="true" />
            {deleting ? t('listings.selection.deleting') : t('listings.selection.deleteSelected')}
          </Button>
        </div>
      ) : result === undefined ? null : (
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
                  setSelectedIds(new Set());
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
                <TableHead className="w-8">
                  <Checkbox
                    aria-label={t('listings.selection.selectAll')}
                    checked={allSelected}
                    indeterminate={!allSelected && someSelected}
                    onCheckedChange={(checked) => {
                      toggleAll(checked);
                    }}
                  />
                </TableHead>
                <TableHead>{t('listings.table.title')}</TableHead>
                <TableHead>{t('listings.table.platform')}</TableHead>
                <TableHead>{t('listings.table.price')}</TableHead>
                <TableHead>{t('listings.table.seller')}</TableHead>
                <TableHead>{t('listings.table.lastSeenAt')}</TableHead>
                <TableHead>{t('listings.table.open')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((listing) => {
                const selected = selectedIds.has(listing.id);
                const title = truncateTitle(listing.title);
                return (
                  <TableRow key={listing.id} data-state={selected ? 'selected' : undefined}>
                    <TableCell>
                      <Checkbox
                        aria-label={t('listings.selection.selectRow', { name: listing.title })}
                        checked={selected}
                        onCheckedChange={() => {
                          toggleRow(listing.id);
                        }}
                      />
                    </TableCell>
                    <TableCell className="max-w-[24rem]">
                      <div className="flex items-center gap-3">
                        <ListingThumbnail url={listing.imageUrls[0]} />
                        <div className="min-w-0 flex-1">
                          <button
                            type="button"
                            className="block max-w-[22rem] cursor-pointer truncate text-left font-medium underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
                            title={listing.title}
                            aria-haspopup="dialog"
                            onClick={() => setSelectedListing(listing)}
                          >
                            {title}
                          </button>
                          <p className="truncate text-xs text-muted-foreground">
                            {listing.externalId}
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {platformLabel(platformOptions, listing.platformId)}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {formatListingPrice(listing, t('listings.common.notAvailable'))}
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
                      {formatListingDate(listing.lastSeenAt)}
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto gap-1 p-0 text-sm"
                        aria-label={`${t('listings.table.open')} ${listing.title}`}
                        onClick={() => {
                          Browser.OpenURL(listing.url);
                        }}
                      >
                        <ExternalLink aria-hidden="true" className="size-3.5" />
                        {t('listings.table.open')}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <Dialog
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!deleting) setDeleteOpen(open);
        }}
      >
        <DialogContent showCloseButton={!deleting}>
          <DialogHeader>
            <DialogTitle>{t('listings.delete.title')}</DialogTitle>
            <DialogDescription>{deleteDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteOpen(false)}
            >
              {t('listings.delete.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting || selectedIds.size === 0}
              onClick={() => {
                void deleteRequested();
              }}
            >
              {deleting ? t('listings.selection.deleting') : t('listings.delete.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ListingDetailDrawer
        listing={selectedListing}
        platformName={
          selectedListing === null ? '' : platformLabel(platformOptions, selectedListing.platformId)
        }
        onClose={() => setSelectedListing(null)}
      />
      <EntityDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
    </div>
  );
}
