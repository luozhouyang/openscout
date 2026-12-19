import type {
  OpsCreateListingResult,
  OpsListing,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Package } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT } from '../../../i18n';
import { OpsProductsService } from '../../../lib/bindings';
import { fetchAllConnections, fetchPlatformCatalog, platformOptions } from '../shared/connections';
import { formatMinorAmount, minorToInputValue, parsePriceToMinor } from '../shared/format';
import { OpsPagination, useCursorPager } from '../shared/pagination';
import { CreateListingDialog } from './create-listing-dialog';

export { formatMinorAmount, minorToInputValue, parsePriceToMinor };

interface ErrorInfo {
  code?: string;
  message: string;
}

interface EditTarget {
  connectionId: string;
  externalListingId: string;
  title: string;
  priceMinor: number;
  currency: string;
}

function errorInfo(cause: unknown, fallback: string): ErrorInfo {
  const raw =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'object' && cause !== null && 'message' in cause
        ? (cause as { message?: unknown }).message
        : typeof cause === 'string'
          ? cause
          : undefined;
  const redacted = typeof raw === 'string' ? redactFailureReason(raw) : undefined;
  const message = redacted !== undefined && redacted !== '' ? redacted : fallback;
  const code =
    typeof cause === 'object' && cause !== null && 'code' in cause
      ? (cause as { code?: unknown }).code
      : undefined;
  return {
    ...(typeof code === 'string' && code.length > 0 ? { code } : {}),
    message,
  };
}

function connectionLabel(connection: {
  id: string;
  shopName?: string;
  shopExternalId?: string;
}): string {
  const shopName = connection.shopName?.trim() ?? '';
  if (shopName !== '') {
    return shopName;
  }
  const externalId = connection.shopExternalId?.trim() ?? '';
  if (externalId !== '') {
    return externalId;
  }
  return connection.id;
}

function hasAttributes(attributes: Record<string, unknown> | null | undefined): boolean {
  return (
    attributes !== null &&
    attributes !== undefined &&
    typeof attributes === 'object' &&
    Object.keys(attributes).length > 0
  );
}

function MetaField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}

/**
 * Products page for the API-first ops workspace. Listings and their native
 * Items/Variants are read live from the selected connection's platform API;
 * edits are pushed directly to the platform when productsWrite is supported.
 */
export function ProductsPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const emptyValue = t('opsProducts.list.emptyValue');

  const [platformFilter, setPlatformFilter] = useState('');
  const [selectedConnectionId, setSelectedConnectionId] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [appliedStatus, setAppliedStatus] = useState('');

  const [selectedListing, setSelectedListing] = useState<
    { connectionId: string; externalListingId: string } | undefined
  >(undefined);
  const [editingListing, setEditingListing] = useState<EditTarget | undefined>(undefined);
  const [editTitle, setEditTitle] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editError, setEditError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [createOpen, setCreateOpen] = useState(false);
  const pager = useCursorPager();

  const connectionsQuery = useBindingQuery(
    ['ops', 'products', 'connections'],
    () => fetchAllConnections(),
    { staleTime: 30_000 },
  );
  const connections = connectionsQuery.data ?? [];
  const catalogQuery = useBindingQuery(
    ['ops', 'platforms', 'catalog'],
    () => fetchPlatformCatalog(),
    { staleTime: 60_000 },
  );
  const catalog = catalogQuery.data ?? [];
  const platformChoices = platformOptions(catalog, connections);

  const visibleConnections =
    platformFilter === ''
      ? connections
      : connections.filter((connection) => (connection.platform ?? '').trim() === platformFilter);
  const activeConnection =
    visibleConnections.find((connection) => connection.id === selectedConnectionId) ??
    visibleConnections[0];
  const activeConnectionId = activeConnection?.id ?? '';
  const activePlatform = activeConnection?.platform ?? '';
  const productsRead = activeConnection?.capabilities?.productsRead === true;
  const canWrite = activeConnection?.capabilities?.productsWrite === true;
  const canCreate = activeConnection?.capabilities?.productsCreate === true;
  const canLoadListings = activeConnectionId !== '' && productsRead;

  const listingsQuery = useQuery({
    queryKey: [
      'ops',
      'products',
      'listings',
      activeConnectionId,
      appliedQuery,
      appliedStatus,
      pager.cursor ?? '',
      pager.pageSize,
    ],
    queryFn: () =>
      OpsProductsService.ListListings({
        connectionId: activeConnectionId,
        limit: pager.pageSize,
        ...(appliedQuery !== '' ? { query: appliedQuery } : {}),
        ...(appliedStatus !== '' ? { status: appliedStatus } : {}),
        ...(pager.cursor !== undefined ? { cursor: pager.cursor } : {}),
      }),
    enabled: canLoadListings,
    staleTime: 30_000,
  });
  const listings = listingsQuery.data?.items ?? [];
  const nextCursor = (listingsQuery.data?.nextCursor ?? '').trim();

  const matchingSelection =
    selectedListing !== undefined && selectedListing.connectionId === activeConnectionId
      ? selectedListing
      : undefined;
  const selectedListingId = matchingSelection?.externalListingId;

  const detailQuery = useBindingQuery(
    ['ops', 'products', 'detail', activeConnectionId, selectedListingId ?? ''],
    () =>
      OpsProductsService.GetListing({
        connectionId: activeConnectionId,
        externalListingId: selectedListingId ?? '',
      }),
    {
      enabled: productsRead && activeConnectionId !== '' && selectedListingId !== undefined,
      staleTime: 30_000,
    },
  );

  useEffect(() => {
    setSelectedListing(undefined);
    setEditingListing(undefined);
    setEditError(undefined);
    setNotice(undefined);
    setCreateOpen(false);
    pager.reset();
  }, [activeConnectionId, pager.reset]);

  const clearDetailState = (): void => {
    setSelectedListing(undefined);
    setEditingListing(undefined);
    setEditError(undefined);
    setNotice(undefined);
    setCreateOpen(false);
  };

  const handlePreviousPage = (): void => {
    clearDetailState();
    pager.goPrevious();
  };

  const handleNextPage = (): void => {
    if (nextCursor === '') {
      return;
    }
    clearDetailState();
    pager.goNext(nextCursor);
  };

  const handlePageSizeChange = (pageSize: number): void => {
    clearDetailState();
    pager.setPageSize(pageSize);
  };

  const handlePlatformChange = (value: string): void => {
    setPlatformFilter(value);
    setSelectedConnectionId('');
    clearDetailState();
    setCreateOpen(false);
    pager.reset();
  };

  const handleConnectionChange = (value: string): void => {
    setSelectedConnectionId(value);
    clearDetailState();
    setCreateOpen(false);
    pager.reset();
  };

  const handleFilterSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nextQuery = searchDraft.trim();
    const nextStatus = statusDraft.trim();
    const wasFirstPage = pager.cursor === undefined;
    clearDetailState();
    pager.reset();
    if (nextQuery === appliedQuery && nextStatus === appliedStatus) {
      if (canLoadListings) {
        if (wasFirstPage) {
          void listingsQuery.refetch();
        } else {
          void queryClient.invalidateQueries({ queryKey: ['ops', 'products', 'listings'] });
        }
      }
      return;
    }
    setAppliedQuery(nextQuery);
    setAppliedStatus(nextStatus);
  };

  const handleResetFilters = (): void => {
    setSearchDraft('');
    setStatusDraft('');
    clearDetailState();
    pager.reset();
    setAppliedQuery('');
    setAppliedStatus('');
  };

  const handleRefresh = async (): Promise<void> => {
    clearDetailState();
    pager.reset();
    queryClient.removeQueries({ queryKey: ['ops', 'products', 'detail'] });
    if (canLoadListings) {
      await queryClient.invalidateQueries({ queryKey: ['ops', 'products', 'listings'] });
    }
  };

  const handleCreated = (result: OpsCreateListingResult): void => {
    setCreateOpen(false);
    pager.reset();
    const createdTitle = (result.listing?.title ?? '').trim();
    const createdId = (result.listing?.externalListingId ?? '').trim();
    const title = createdTitle !== '' ? createdTitle : createdId;
    const id = createdId !== '' ? createdId : title;
    setNotice(t('opsProducts.create.success', { title, id }));
    void queryClient.invalidateQueries({
      queryKey: ['ops', 'products', 'listings', activeConnectionId],
    });
  };

  const openDetail = (listing: OpsListing): void => {
    if (!productsRead || activeConnectionId === '') {
      return;
    }
    setSelectedListing({
      connectionId: activeConnectionId,
      externalListingId: listing.externalListingId,
    });
    setEditingListing(undefined);
    setEditError(undefined);
    setNotice(undefined);
  };

  const startEdit = (listing: OpsListing): void => {
    if (!canWrite || activeConnectionId === '') {
      return;
    }
    setEditingListing({
      connectionId: activeConnectionId,
      externalListingId: listing.externalListingId,
      title: listing.title ?? '',
      priceMinor: listing.priceMinor ?? 0,
      currency: listing.currency ?? '',
    });
    setEditTitle(listing.title ?? '');
    setEditPrice(minorToInputValue(listing.priceMinor ?? 0));
    setEditError(undefined);
    setNotice(undefined);
  };

  const closeEdit = (): void => {
    if (saving) {
      return;
    }
    setEditingListing(undefined);
    setEditError(undefined);
  };

  const handleUpdate = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (editingListing === undefined) {
      return;
    }
    if (!canWrite || editingListing.connectionId !== activeConnectionId) {
      setEditError(t('opsProducts.edit.unsupported'));
      return;
    }
    setEditError(undefined);
    const title = editTitle.trim();
    if (title === '') {
      setEditError(t('opsProducts.edit.titleRequired'));
      return;
    }
    const priceMinor = parsePriceToMinor(editPrice);
    if (priceMinor === null) {
      setEditError(t('opsProducts.edit.priceInvalid'));
      return;
    }
    setSaving(true);
    try {
      await OpsProductsService.UpdateListing({
        connectionId: activeConnectionId,
        externalListingId: editingListing.externalListingId,
        title,
        priceMinor,
      });
      setEditingListing(undefined);
      setEditError(undefined);
      setNotice(t('opsProducts.updateSuccess'));
      await queryClient.invalidateQueries({ queryKey: ['ops', 'products', 'listings'] });
      await queryClient.invalidateQueries({ queryKey: ['ops', 'products', 'detail'] });
    } catch (cause) {
      setEditError(errorInfo(cause, t('opsProducts.edit.errorFallback')).message);
    } finally {
      setSaving(false);
    }
  };

  const connectionsError =
    connectionsQuery.error !== null && connectionsQuery.error !== undefined
      ? errorInfo(connectionsQuery.error, t('opsProducts.connections.errorFallback'))
      : undefined;
  const listingsError =
    listingsQuery.error !== null && listingsQuery.error !== undefined
      ? errorInfo(listingsQuery.error, t('opsProducts.list.errorFallback'))
      : undefined;
  const detailError =
    detailQuery.error !== null && detailQuery.error !== undefined
      ? errorInfo(detailQuery.error, t('opsProducts.detail.errorFallback'))
      : undefined;

  const showEditForm =
    canWrite && editingListing !== undefined && editingListing.connectionId === activeConnectionId;
  const detail = detailQuery.data;
  const detailListing = detail?.listing;
  const detailItems = detail?.items ?? [];

  const displayText = (value: string | null | undefined): string => {
    const trimmed = (value ?? '').trim();
    return trimmed === '' ? emptyValue : trimmed;
  };

  const renderUrl = (url: string | null | undefined): ReactNode => {
    const trimmed = (url ?? '').trim();
    if (trimmed === '') {
      return emptyValue;
    }
    return (
      <a
        href={trimmed}
        target="_blank"
        rel="noreferrer"
        className="break-all underline underline-offset-3"
      >
        {trimmed}
      </a>
    );
  };

  return (
    <PageShell>
      <PageHeader
        title={t('opsProducts.title')}
        description={t('opsProducts.description')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!canLoadListings || listingsQuery.isFetching}
              onClick={() => void handleRefresh()}
            >
              {t('opsProducts.refresh')}
            </Button>
            <Button
              size="sm"
              disabled={!canCreate || activeConnectionId === ''}
              onClick={() => setCreateOpen(true)}
            >
              {t('opsProducts.create.open')}
            </Button>
          </div>
        }
      />

      {connectionsQuery.isLoading && connectionsQuery.data === undefined ? (
        <LoadingState label={t('opsProducts.connections.loading')} rows={1} />
      ) : null}

      {connectionsError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>
            {connectionsError.code ?? t('opsProducts.connections.errorTitle')}
          </AlertTitle>
          <AlertDescription>
            <p>{connectionsError.message}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void connectionsQuery.refetch()}
            >
              {t('opsProducts.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {connectionsQuery.data !== undefined &&
      connectionsQuery.error === null &&
      connections.length === 0 ? (
        <EmptyState
          icon={Package}
          title={t('opsProducts.connections.emptyTitle')}
          description={t('opsProducts.connections.emptyDescription')}
          action={
            <a href="#/ops/stores" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              {t('opsProducts.connections.emptyAction')}
            </a>
          }
        />
      ) : null}

      {connections.length > 0 ? (
        <Card size="sm">
          <CardContent className="pt-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                id="ops-products-platform"
                label={t('opsProducts.connections.platformLabel')}
                value={platformFilter}
                options={[{ value: '', label: t('ops.common.allPlatforms') }, ...platformChoices]}
                onValueChange={handlePlatformChange}
              />
              <SelectField
                id="ops-products-connection"
                label={t('opsProducts.connections.connectionLabel')}
                value={activeConnectionId}
                options={visibleConnections.map((connection) => ({
                  value: connection.id,
                  label: connectionLabel(connection),
                }))}
                onValueChange={handleConnectionChange}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      {connections.length > 0 ? (
        <Card size="sm">
          <CardContent className="pt-4">
            <form
              className="grid gap-4 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end"
              onSubmit={handleFilterSubmit}
            >
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-products-query">{t('opsProducts.filter.query')}</Label>
                <Input
                  id="ops-products-query"
                  value={searchDraft}
                  placeholder={t('opsProducts.filter.queryPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setSearchDraft(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="ops-products-status">{t('opsProducts.filter.status')}</Label>
                <Input
                  id="ops-products-status"
                  value={statusDraft}
                  placeholder={t('opsProducts.filter.statusPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setStatusDraft(event.target.value)}
                />
              </div>
              <Button type="submit" variant="outline" size="sm">
                {t('opsProducts.filter.submit')}
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={handleResetFilters}>
                {t('opsProducts.filter.reset')}
              </Button>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {notice !== undefined ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      {connections.length > 0 && visibleConnections.length === 0 ? (
        <EmptyState
          icon={Package}
          title={t('opsProducts.connections.noConnectionsForPlatform')}
          action={
            <a href="#/ops/stores" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
              {t('opsProducts.connections.emptyAction')}
            </a>
          }
        />
      ) : null}

      {activeConnection !== undefined && !productsRead ? (
        <Alert>
          <CircleAlert />
          <AlertTitle>{t('opsProducts.unsupported.title')}</AlertTitle>
          <AlertDescription>{t('opsProducts.unsupported.description')}</AlertDescription>
        </Alert>
      ) : null}

      {activeConnection !== undefined && productsRead && !canWrite ? (
        <p className="text-sm text-muted-foreground">{t('opsProducts.edit.unsupported')}</p>
      ) : null}

      {showEditForm ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('opsProducts.edit.title')}</CardTitle>
            <CardDescription>{t('opsProducts.edit.description')}</CardDescription>
          </CardHeader>
          <form onSubmit={(event) => void handleUpdate(event)}>
            <CardContent className="flex flex-col gap-4">
              {editError !== undefined ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t('opsProducts.edit.error')}</AlertTitle>
                  <AlertDescription>{editError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-edit-title">{t('opsProducts.edit.titleLabel')}</Label>
                  <Input
                    id="ops-product-edit-title"
                    value={editTitle}
                    disabled={saving}
                    autoComplete="off"
                    onChange={(event) => setEditTitle(event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ops-product-edit-price">{t('opsProducts.edit.priceLabel')}</Label>
                  <Input
                    id="ops-product-edit-price"
                    value={editPrice}
                    inputMode="decimal"
                    disabled={saving}
                    aria-describedby="ops-product-edit-price-hint"
                    autoComplete="off"
                    onChange={(event) => setEditPrice(event.target.value)}
                  />
                  <p id="ops-product-edit-price-hint" className="text-xs text-muted-foreground">
                    {t('opsProducts.edit.priceHint')}
                  </p>
                </div>
              </div>
            </CardContent>
            <CardFooter className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? t('opsProducts.edit.saving') : t('opsProducts.edit.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={closeEdit}
              >
                {t('opsProducts.edit.cancel')}
              </Button>
            </CardFooter>
          </form>
        </Card>
      ) : null}

      {canLoadListings && listingsQuery.isLoading ? (
        <LoadingState label={t('opsProducts.list.loading')} rows={3} />
      ) : null}

      {listingsError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{listingsError.code ?? t('opsProducts.list.errorTitle')}</AlertTitle>
          <AlertDescription>
            <p>{listingsError.message}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => void listingsQuery.refetch()}
            >
              {t('opsProducts.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {canLoadListings &&
      listingsQuery.isSuccess &&
      listings.length === 0 &&
      listingsError === undefined ? (
        <EmptyState
          icon={Package}
          title={t('opsProducts.list.emptyTitle')}
          description={t('opsProducts.list.emptyDescription')}
        />
      ) : null}

      {canLoadListings && listings.length > 0 ? (
        <div className="rounded-lg border border-border">
          <Table aria-label={t('opsProducts.list.aria')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('opsProducts.list.title')}</TableHead>
                <TableHead>{t('opsProducts.list.status')}</TableHead>
                <TableHead>{t('opsProducts.list.price')}</TableHead>
                <TableHead>{t('opsProducts.list.externalListingId')}</TableHead>
                <TableHead>{t('opsProducts.list.url')}</TableHead>
                <TableHead>{t('opsProducts.list.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listings.map((listing, index) => {
                const title = (listing.title ?? '').trim();
                const displayTitle = title === '' ? emptyValue : title;
                const status = (listing.status ?? '').trim();
                return (
                  <TableRow
                    key={`${listing.externalListingId}-${index}`}
                    className="cursor-pointer"
                    onClick={() => openDetail(listing)}
                  >
                    <TableCell className="max-w-xs truncate whitespace-normal">
                      {displayTitle}
                    </TableCell>
                    <TableCell>
                      {status === '' ? emptyValue : <Badge variant="outline">{status}</Badge>}
                    </TableCell>
                    <TableCell>{formatMinorAmount(listing.priceMinor, listing.currency)}</TableCell>
                    <TableCell>{displayText(listing.externalListingId)}</TableCell>
                    <TableCell>{renderUrl(listing.url)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label={t('opsProducts.action.viewNamed', {
                            name: title === '' ? listing.externalListingId : title,
                          })}
                          onClick={(event) => {
                            event.stopPropagation();
                            openDetail(listing);
                          }}
                        >
                          {t('opsProducts.action.view')}
                        </Button>
                        {canWrite ? (
                          <Button
                            variant="outline"
                            size="xs"
                            aria-label={t('opsProducts.action.editNamed', {
                              name: title === '' ? listing.externalListingId : title,
                            })}
                            onClick={(event) => {
                              event.stopPropagation();
                              startEdit(listing);
                            }}
                          >
                            {t('opsProducts.action.edit')}
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {canLoadListings ? (
        <OpsPagination
          page={pager.page}
          pageSize={pager.pageSize}
          hasPrevious={pager.canGoPrevious}
          hasNext={nextCursor !== ''}
          onPrevious={handlePreviousPage}
          onNext={handleNextPage}
          onPageSizeChange={handlePageSizeChange}
        />
      ) : null}

      {canLoadListings && selectedListingId !== undefined ? (
        <Card size="sm">
          <CardHeader className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <CardTitle>{t('opsProducts.detail.heading')}</CardTitle>
              <CardDescription>{t('opsProducts.detail.description')}</CardDescription>
            </div>
            {canWrite && detailListing !== undefined ? (
              <Button
                variant="outline"
                size="sm"
                aria-label={t('opsProducts.action.editDetailNamed', {
                  name: (detailListing.title ?? '').trim() || detailListing.externalListingId,
                })}
                onClick={() => startEdit(detailListing)}
              >
                {t('opsProducts.action.edit')}
              </Button>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {detailQuery.isLoading ? (
              <LoadingState label={t('opsProducts.detail.loading')} rows={2} />
            ) : null}

            {detailError !== undefined ? (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{detailError.code ?? t('opsProducts.detail.errorTitle')}</AlertTitle>
                <AlertDescription>
                  <p>{detailError.message}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-2"
                    onClick={() => void detailQuery.refetch()}
                  >
                    {t('opsProducts.detail.retry')}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {!detailQuery.isLoading && detailError === undefined && detail !== undefined ? (
              <>
                <dl className="grid gap-3 sm:grid-cols-2">
                  <MetaField label={t('opsProducts.detail.title')}>
                    {displayText(detailListing?.title)}
                  </MetaField>
                  <MetaField label={t('opsProducts.detail.status')}>
                    {displayText(detailListing?.status)}
                  </MetaField>
                  <MetaField label={t('opsProducts.detail.price')}>
                    {formatMinorAmount(detailListing?.priceMinor, detailListing?.currency)}
                  </MetaField>
                  <MetaField label={t('opsProducts.detail.externalListingId')}>
                    {displayText(detailListing?.externalListingId)}
                  </MetaField>
                  <MetaField label={t('opsProducts.detail.url')}>
                    {renderUrl(detailListing?.url)}
                  </MetaField>
                </dl>

                {hasAttributes(detailListing?.attributes) ? (
                  <details className="rounded-lg border border-border p-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      {t('opsProducts.detail.listingAttributes')}
                    </summary>
                    <pre className="mt-2 overflow-auto text-xs whitespace-pre-wrap">
                      {JSON.stringify(detailListing?.attributes, null, 2)}
                    </pre>
                  </details>
                ) : null}

                <section className="flex flex-col gap-3">
                  <h3 className="text-base font-medium">{t('opsProducts.detail.itemsHeading')}</h3>
                  {detailItems.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {t('opsProducts.detail.itemsEmpty')}
                    </p>
                  ) : (
                    <div className="flex flex-col gap-3">
                      {detailItems.map((item, index) => {
                        const identifiers = item.identifiers ?? [];
                        return (
                          <article
                            key={`${item.externalItemId}-${index}`}
                            className="flex flex-col gap-3 rounded-lg border border-border p-4"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <h4 className="text-sm font-medium">{displayText(item.title)}</h4>
                              {item.status?.trim() ? (
                                <Badge variant="outline">{item.status}</Badge>
                              ) : (
                                <span className="text-sm text-muted-foreground">{emptyValue}</span>
                              )}
                            </div>
                            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                              <MetaField label={t('opsProducts.detail.item.externalItemId')}>
                                {displayText(item.externalItemId)}
                              </MetaField>
                              <MetaField label={t('opsProducts.detail.item.parentItemId')}>
                                {displayText(item.parentItemId)}
                              </MetaField>
                              <MetaField label={t('opsProducts.detail.item.itemType')}>
                                {displayText(item.itemType)}
                              </MetaField>
                              <MetaField label={t('opsProducts.detail.item.sellerSku')}>
                                {displayText(item.sellerSku)}
                              </MetaField>
                              <MetaField label={t('opsProducts.detail.item.price')}>
                                {formatMinorAmount(item.priceMinor, item.currency)}
                              </MetaField>
                              <MetaField label={t('opsProducts.detail.item.status')}>
                                {displayText(item.status)}
                              </MetaField>
                            </dl>
                            <div>
                              <dt className="text-xs text-muted-foreground">
                                {t('opsProducts.detail.item.identifiers')}
                              </dt>
                              {identifiers.length === 0 ? (
                                <dd className="text-sm">
                                  {t('opsProducts.detail.item.identifiersNone')}
                                </dd>
                              ) : (
                                <dd>
                                  <ul className="mt-1 flex flex-wrap gap-2">
                                    {identifiers.map((identifier) => (
                                      <li
                                        key={`${identifier.type}:${identifier.value}`}
                                        className="rounded border border-border px-2 py-0.5 text-xs"
                                      >
                                        {identifier.type}: {identifier.value}
                                      </li>
                                    ))}
                                  </ul>
                                </dd>
                              )}
                            </div>
                            {hasAttributes(item.attributes) ? (
                              <details className="rounded-lg border border-border p-3">
                                <summary className="cursor-pointer text-sm font-medium">
                                  {t('opsProducts.detail.item.attributes')}
                                </summary>
                                <pre className="mt-2 overflow-auto text-xs whitespace-pre-wrap">
                                  {JSON.stringify(item.attributes, null, 2)}
                                </pre>
                              </details>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {activeConnection !== undefined ? (
        <CreateListingDialog
          open={createOpen}
          connection={activeConnection}
          platform={activePlatform}
          onClose={() => setCreateOpen(false)}
          onCreated={handleCreated}
        />
      ) : null}
    </PageShell>
  );
}
