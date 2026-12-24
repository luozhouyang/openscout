import { PlatformsService, ProductsService } from '../lib/bindings';
import type {
  Platform,
  ProductDecision,
  ProductListInput,
  ProductStatus,
  ProductSummary,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@openscout/ui/components/tabs';
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  GitCompareArrows,
  GitMerge,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { MISSING_VALUE } from '../features/products/format';
import { KeywordBackfillAlert } from '../features/products/keyword-backfill-alert';
import {
  MergeReview,
  type MergeReviewGroup,
  type MergeReviewLabels,
  type MergeResolveInput,
} from '../features/products/merge-review';
import {
  ProductFilters,
  type ProductSort,
  type ProductView,
} from '../features/products/product-filters';
import { DeleteProductsDialog } from '../features/products/delete-products-dialog';
import { ProductTable } from '../features/products/product-table';
import { EntityDrawer, type EntityDrawerTarget } from '../features/products/entity-drawer';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';

/** Rows per page for the product workspace. */
const PAGE_SIZE = 50;
/** The pending-merge queue keeps its own larger first page. */
const MATCH_QUEUE_LIMIT = 100;

/** Workflow tabs. Pending merges is a queue with its own header entry. */
const VIEWS: readonly ProductView[] = ['inbox', 'all', 'provisional', 'reject', 'archived'];

export interface InitialProductView {
  view: ProductView;
  redirectTo?: string;
}

const MERGE_VIEW: ProductView = 'pendingMerges';

interface ViewFilters {
  status?: ProductStatus;
  decision?: ProductDecision;
  /** The archived view opts in explicitly; every other view hides archived rows. */
  includeArchived?: boolean;
}

function viewFilters(view: ProductView): ViewFilters {
  switch (view) {
    case 'inbox':
      return { decision: 'undecided' };
    case 'provisional':
      return { status: 'provisional' };
    case 'archived':
      return { status: 'archived', includeArchived: true };
    case 'reject':
      return { decision: 'reject' };
    default:
      return {};
  }
}

export function readProductViewFromHash(hash: string): InitialProductView {
  const value = new URLSearchParams(hash.split('?')[1] ?? '').get('view');
  if (value === 'watch' || value === 'pursue') {
    return { view: 'inbox', redirectTo: `#/tracking?stage=${value}` };
  }
  return value !== null && (VIEWS as readonly string[]).includes(value)
    ? { view: value as ProductView }
    : { view: 'inbox' };
}

function errorText(error: Error | null | undefined, fallback: string): string {
  const message = error?.message?.trim();
  return message === undefined || message.length === 0 ? fallback : message;
}

function caughtMessage(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message.trim() !== '' ? caught.message : fallback;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** A compact page window; the pager never renders more than five numbers. */
function pageWindow(pageIndex: number, pageCount: number): number[] {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index);
  }
  const start = Math.max(0, Math.min(pageIndex - 2, pageCount - 5));
  return Array.from({ length: 5 }, (_, index) => start + index);
}

interface ProductPagerProps {
  pageIndex: number;
  pageCount: number;
  rangeStart: number;
  rangeEnd: number;
  total: number;
  onPageChange: (page: number) => void;
}

/** Prev/next plus direct page numbers; hidden when everything fits one page. */
function ProductPager({
  pageIndex,
  pageCount,
  rangeStart,
  rangeEnd,
  total,
  onPageChange,
}: ProductPagerProps) {
  const t = useT();
  if (pageCount <= 1) {
    return null;
  }
  return (
    <nav
      aria-label={t('products.pagination.label')}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
    >
      <p className="text-xs text-muted-foreground">
        {t('products.pagination.range', { start: rangeStart, end: rangeEnd, total })}
      </p>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t('products.pagination.previous')}
          disabled={pageIndex === 0}
          onClick={() => onPageChange(pageIndex - 1)}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        {pageWindow(pageIndex, pageCount).map((page) => (
          <Button
            key={page}
            type="button"
            size="sm"
            variant={page === pageIndex ? 'secondary' : 'ghost'}
            aria-current={page === pageIndex ? 'page' : undefined}
            aria-label={t('products.pagination.goTo', { page: page + 1 })}
            onClick={() => onPageChange(page)}
          >
            {page + 1}
          </Button>
        ))}
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label={t('products.pagination.next')}
          disabled={pageIndex >= pageCount - 1}
          onClick={() => onPageChange(pageIndex + 1)}
        >
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </nav>
  );
}

/**
 * Product workspace: the decision table, filters, batch actions and the merge
 * review queue. Metrics the read model omits stay visible as em dashes rather
 * than being turned into zeros.
 */
export function ProductsPage() {
  const t = useT();
  const initialView = useState(() => readProductViewFromHash(window.location.hash))[0];
  const [view, setView] = useState<ProductView>(initialView.view);
  const [trackingFeedback, setTrackingFeedback] = useState<'watch' | 'pursue' | undefined>(
    undefined,
  );
  const redirectTo = initialView.redirectTo;
  const [platformId, setPlatformId] = useState('');
  const [keywordId, setKeywordId] = useState('');
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [sort, setSort] = useState<ProductSort>('lastSeen');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [mergeSelection, setMergeSelection] = useState<ProductSummary[] | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<ProductSummary[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (redirectTo !== undefined) {
      window.location.hash = redirectTo;
    }
  }, [redirectTo]);

  // Hidden ids from another page or filter must not survive a navigation.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [view, platformId, keywordId, query, sort, pageIndex]);

  const platformsQuery = useBindingQuery(['platforms', 'list'], () =>
    PlatformsService.ListPlatforms(),
  );
  const platforms: readonly Platform[] = Array.isArray(platformsQuery.data)
    ? platformsQuery.data
    : [];
  const keywordFacetsQuery = useBindingQuery(['products', 'listKeywordFacets'], () =>
    ProductsService.ListProductKeywordFacets(),
  );
  const keywordFacets = Array.isArray(keywordFacetsQuery.data) ? keywordFacetsQuery.data : [];

  const listInput: ProductListInput & { includeArchived?: boolean } = {
    limit: PAGE_SIZE,
    offset: pageIndex * PAGE_SIZE,
    sort,
    ...(platformId === '' ? {} : { platformId }),
    ...(keywordId === '' ? {} : { keywordId }),
    ...(query === undefined ? {} : { query }),
    ...viewFilters(view),
  };
  const listQuery = useBindingQuery(
    ['products', 'list', listInput],
    () =>
      ProductsService.ListProducts(listInput as Parameters<typeof ProductsService.ListProducts>[0]),
    {
      enabled: view !== 'pendingMerges',
    },
  );
  const matchQueueInput = { limit: MATCH_QUEUE_LIMIT };
  const matchQueue = useBindingQuery(
    ['products', 'listMatches', matchQueueInput],
    () => ProductsService.ListProductMatches(matchQueueInput),
    {
      enabled: view === 'pendingMerges',
    },
  );
  const badgeInput = { limit: 1 };
  const badgeQuery = useBindingQuery(['products', 'listMatches', badgeInput], () =>
    ProductsService.ListProductMatches(badgeInput),
  );

  // Archived rows are read-only, so batch writes are disabled in that view.
  const archivedView = view === 'archived';
  const items = (listQuery.data?.items ?? []) as unknown as ProductSummary[];
  const total = listQuery.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : pageIndex * PAGE_SIZE + 1;
  const rangeEnd = pageIndex * PAGE_SIZE + items.length;
  const pendingTotal = badgeQuery.data?.total ?? 0;
  const selectedRows = items.filter((row) => selectedIds.has(row.id));

  // A refetch can shrink the result set; never leave the user on a dead page.
  useEffect(() => {
    if (listQuery.data === undefined) {
      return;
    }
    if (pageIndex > pageCount - 1) {
      setPageIndex(pageCount - 1);
    }
  }, [listQuery.data, pageIndex, pageCount]);

  const refetchAll = (): void => {
    void listQuery.refetch();
    void matchQueue.refetch();
    void badgeQuery.refetch();
    void keywordFacetsQuery.refetch();
  };

  // Stable identity: ProductFilters debounces against this callback.
  const handleSearch = useCallback((value: string | undefined): void => {
    setQuery(value);
    setPageIndex(0);
  }, []);

  const clearFilters = (): void => {
    setPlatformId('');
    setKeywordId('');
    setQuery(undefined);
    setPageIndex(0);
  };

  const toggleRow = (id: string): void => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleAll = (selected: boolean): void => {
    setSelectedIds(selected ? new Set(items.map((row) => row.id)) : new Set());
  };

  /**
   * Batch actions fail as a unit: the visible error names the action, and the
   * selection is kept so the user can retry without re-picking rows.
   */
  const runBatchAction = async (
    action: () => Promise<unknown>,
    errorKey: string,
  ): Promise<boolean> => {
    setActionError(null);
    try {
      await action();
    } catch (caught) {
      setActionError(
        t(errorKey, {
          message: caughtMessage(caught, t('products.actions.error.fallback')),
        }),
      );
      return false;
    }
    setSelectedIds(new Set());
    refetchAll();
    return true;
  };

  const applyDecision = async (decision: ProductDecision): Promise<void> => {
    setTrackingFeedback(undefined);
    const ok = await runBatchAction(
      () =>
        Promise.all(
          selectedRows.map((row) => ProductsService.UpdateProduct({ id: row.id, decision })),
        ),
      'products.actions.error.decision',
    );
    if (ok && (decision === 'watch' || decision === 'pursue')) {
      setTrackingFeedback(decision);
    }
  };

  const archiveSelected = async (): Promise<void> => {
    await runBatchAction(
      () => Promise.all(selectedRows.map((row) => ProductsService.ArchiveProduct({ id: row.id }))),
      'products.actions.error.archive',
    );
  };

  const requestDelete = (rows: readonly ProductSummary[]): void => {
    if (rows.length === 0) {
      return;
    }
    setActionError(null);
    setDeleteTargets([...rows]);
  };

  const deleteRequested = async (): Promise<void> => {
    const targets = deleteTargets;
    if (targets === null || targets.length === 0) {
      return;
    }
    setActionError(null);
    setDeleting(true);
    try {
      await Promise.all(targets.map((row) => ProductsService.DeleteProduct({ id: row.id })));
      setSelectedIds(new Set());
      setTrackingFeedback(undefined);
    } catch (caught) {
      setActionError(
        t('products.actions.error.delete', {
          message: caughtMessage(caught, t('products.actions.error.fallback')),
        }),
      );
    } finally {
      setDeleting(false);
      setDeleteTargets(null);
      refetchAll();
    }
  };

  const resolveMatch = async (input: MergeResolveInput): Promise<unknown> => {
    const result = await ProductsService.ResolveProductMatch(input);
    refetchAll();
    return result;
  };

  const mergeSelectionInto = async (target: ProductSummary): Promise<unknown> => {
    const sourceIds = (mergeSelection ?? [])
      .map((product) => product.id)
      .filter((id) => id !== target.id);
    const result = await ProductsService.MergeProducts({ targetId: target.id, sourceIds });
    setMergeSelection(null);
    setSelectedIds(new Set());
    refetchAll();
    return result;
  };

  const goToPage = (next: number): void => {
    setPageIndex(next);
    setMergeSelection(null);
    setActionError(null);
    document.getElementById('products-table')?.scrollIntoView?.({ block: 'start' });
  };

  const exportCsv = async (): Promise<void> => {
    if (typeof URL.createObjectURL !== 'function' || exporting) {
      return;
    }
    setExporting(true);
    setActionError(null);
    try {
      // Export the whole filtered result set, not just the visible page.
      const exported: ProductSummary[] = [];
      let offset = 0;
      let resultTotal = Number.POSITIVE_INFINITY;
      while (offset < resultTotal) {
        const page = await ProductsService.ListProducts({
          ...listInput,
          limit: 100,
          offset,
        } as Parameters<typeof ProductsService.ListProducts>[0]);
        const items = page.items ?? [];
        exported.push(...(items as unknown as ProductSummary[]));
        resultTotal = page.total;
        if (items.length === 0) {
          break;
        }
        offset += items.length;
      }

      const header = [
        t('products.columns.product'),
        t('products.columns.status'),
        t('products.filters.decision'),
        t('products.columns.platforms'),
        t('products.columns.price'),
        t('products.columns.reviews'),
        t('products.columns.lastSeen'),
      ];
      const lines = [
        header,
        ...exported.map((row) => [
          row.canonicalName,
          row.status,
          row.decision,
          row.platforms.join(' | '),
          row.priceRanges.map((range) => `${range.currency} ${range.min}-${range.max}`).join(' | '),
          row.reviewCount === undefined ? '' : String(row.reviewCount),
          row.lastSeenAt ?? '',
        ]),
      ];
      const csv = lines.map((cells) => cells.map(csvCell).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `products-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (caught) {
      setActionError(
        t('products.actions.error.export', {
          message: caughtMessage(caught, t('products.actions.error.fallback')),
        }),
      );
    } finally {
      setExporting(false);
    }
  };

  const mergeLabels: MergeReviewLabels = {
    mergeIntoLeft: t('products.merge.intoLeft'),
    mergeIntoRight: t('products.merge.intoRight'),
    ignore: t('products.merge.ignore'),
    empty: t('products.merge.empty'),
    platforms: t('products.merge.platforms'),
    listings: t('products.merge.listings'),
    price: t('products.merge.price'),
    confidence: t('products.merge.confidence'),
    mixedCurrencies: t('products.price.mixed'),
    notAvailable: MISSING_VALUE,
  };

  const hasFilters = platformId !== '' || keywordId !== '' || query !== undefined;
  const [mergeFirst, ...mergeRest] = mergeSelection ?? [];
  if (redirectTo !== undefined) {
    return null;
  }
  const manualGroups: MergeReviewGroup[] =
    mergeFirst === undefined
      ? []
      : mergeRest.map((other) => ({
          left: mergeFirst,
          right: other,
          matches: [],
          highestConfidence: 0,
        }));

  return (
    <PageShell>
      <PageHeader
        title={t('products.title')}
        description={t('products.description')}
        actions={
          <>
            {pendingTotal === 0 ? null : (
              <Button
                type="button"
                variant={view === MERGE_VIEW ? 'secondary' : 'outline'}
                size="sm"
                aria-pressed={view === MERGE_VIEW}
                onClick={() => {
                  setView(view === MERGE_VIEW ? 'all' : MERGE_VIEW);
                  setPageIndex(0);
                  setMergeSelection(null);
                }}
              >
                <GitMerge aria-hidden="true" />
                {t('products.views.pendingMerges')}
                <Badge variant="secondary">{pendingTotal}</Badge>
              </Button>
            )}
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/compare">
              <GitCompareArrows aria-hidden="true" />
              {t('products.header.compare')}
            </a>
            <a
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              href="#/tracking?stage=watch"
            >
              {t('products.header.tracking')}
            </a>
            <a className={buttonVariants({ variant: 'outline', size: 'sm' })} href="#/listings">
              {t('products.header.collectedListings')}
            </a>
            <Button type="button" variant="outline" size="sm" onClick={refetchAll}>
              <RefreshCw aria-hidden="true" />
              {t('products.filters.refresh')}
            </Button>
          </>
        }
      />

      <Tabs
        value={view === MERGE_VIEW ? '' : view}
        onValueChange={(value) => {
          setView(value as ProductView);
          setPageIndex(0);
          setMergeSelection(null);
          setActionError(null);
          setTrackingFeedback(undefined);
        }}
      >
        <TabsList
          variant="line"
          aria-label={t('products.views.label')}
          className="h-auto flex-wrap justify-start"
        >
          {VIEWS.map((option) => (
            <TabsTrigger key={option} value={option} className="h-8">
              {t(`products.views.${option}`)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {view === 'pendingMerges' ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-medium text-foreground">{t('products.merge.title')}</h2>
              <p className="text-sm text-muted-foreground">{t('products.merge.description')}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setView('all');
                setPageIndex(0);
              }}
            >
              {t('products.merge.back')}
            </Button>
          </div>
          <MergeReview
            groups={(matchQueue.data?.groups ?? []) as unknown as MergeReviewGroup[]}
            onResolve={resolveMatch}
            labels={mergeLabels}
            platforms={platforms}
          />
        </section>
      ) : (
        <>
          {keywordFacetsQuery.data !== undefined && keywordFacets.length === 0 ? (
            <KeywordBackfillAlert
              onCompleted={() => {
                void keywordFacetsQuery.refetch();
                void listQuery.refetch();
              }}
            />
          ) : null}

          <ProductFilters
            platforms={platforms}
            platformId={platformId}
            onPlatformChange={(value) => {
              setPlatformId(value);
              setPageIndex(0);
            }}
            keywordId={keywordId}
            keywordFacets={keywordFacets}
            onKeywordChange={(value) => {
              setKeywordId(value);
              setPageIndex(0);
            }}
            sort={sort}
            onSortChange={(value) => {
              setSort(value);
              setPageIndex(0);
            }}
            query={query}
            onSearch={handleSearch}
            onClearAll={clearFilters}
          />

          {listQuery.data === undefined ? null : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                {t('products.count', { count: total })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={items.length === 0 || exporting}
                onClick={() => {
                  void exportCsv();
                }}
              >
                <Download aria-hidden="true" />
                {exporting ? t('products.actions.exporting') : t('products.actions.exportCsv')}
              </Button>
            </div>
          )}

          {actionError === null ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('products.actions.error.title')}</AlertTitle>
              <AlertDescription>{actionError}</AlertDescription>
            </Alert>
          )}

          {trackingFeedback === undefined ? null : (
            <Alert>
              <AlertTitle>{t('products.actions.addedToTracking')}</AlertTitle>
              <AlertDescription>
                <a
                  className="underline underline-offset-3"
                  href={`#/tracking?stage=${trackingFeedback}`}
                >
                  {t('products.actions.openTracking')}
                </a>
              </AlertDescription>
            </Alert>
          )}

          {selectedRows.length === 0 ? null : (
            <div
              role="group"
              aria-label={t('products.actions.label')}
              className="sticky bottom-4 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-background/95 px-3 py-2 shadow-sm backdrop-blur"
            >
              <span className="text-sm text-muted-foreground">
                {t('products.selection.count', { count: selectedRows.length })}
              </span>
              <Button
                type="button"
                size="sm"
                disabled={archivedView || selectedRows.length < 2}
                onClick={() => {
                  setMergeSelection(selectedRows);
                }}
              >
                <GitMerge aria-hidden="true" />
                {t('products.actions.mergeSelected')}
              </Button>
              <span className="text-sm text-muted-foreground">
                {t('products.actions.setDecision')}
              </span>
              {(['watch', 'pursue', 'reject'] as const).map((decision) => (
                <Button
                  key={decision}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={archivedView}
                  onClick={() => {
                    void applyDecision(decision);
                  }}
                >
                  {t(`products.decision.${decision}`)}
                </Button>
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={archivedView}
                onClick={() => {
                  void archiveSelected();
                }}
              >
                <Archive aria-hidden="true" />
                {t('products.actions.archive')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={deleting}
                onClick={() => {
                  requestDelete(selectedRows);
                }}
              >
                <Trash2 aria-hidden="true" />
                {deleting ? t('products.actions.deleting') : t('products.actions.deleteSelected')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setSelectedIds(new Set());
                  setActionError(null);
                }}
              >
                {t('products.actions.clearSelection')}
              </Button>
            </div>
          )}

          {mergeSelection === null ? null : (
            <section className="flex flex-col gap-3 rounded-xl border border-border p-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-base font-medium text-foreground">
                  {t('products.merge.batchTitle')}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {t('products.merge.batchDescription')}
                </p>
              </div>
              <MergeReview
                groups={manualGroups}
                onResolve={resolveMatch}
                onManualMerge={mergeSelectionInto}
                labels={mergeLabels}
                platforms={platforms}
              />
              <div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setMergeSelection(null);
                  }}
                >
                  {t('products.merge.cancel')}
                </Button>
              </div>
            </section>
          )}

          {listQuery.isLoading && listQuery.data === undefined ? (
            <LoadingState label={t('products.load.loading')} rows={6} />
          ) : listQuery.error !== null ? (
            <EmptyState
              title={t('products.load.error.title')}
              description={errorText(listQuery.error, t('products.load.error.fallback'))}
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void listQuery.refetch();
                  }}
                >
                  {t('products.load.retry')}
                </Button>
              }
            />
          ) : items.length === 0 ? (
            hasFilters ? (
              <EmptyState
                title={t('products.empty.filteredTitle')}
                description={t('products.empty.filteredDescription')}
                action={
                  <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                    {t('products.empty.clearFilters')}
                  </Button>
                }
              />
            ) : view !== 'all' && view !== 'inbox' ? (
              <EmptyState
                title={t('products.empty.viewTitle')}
                description={t('products.empty.viewDescription')}
                action={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setView('all');
                      setPageIndex(0);
                    }}
                  >
                    {t('products.empty.viewAction')}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title={t('products.empty.title')}
                description={t('products.empty.description')}
                action={
                  <a
                    className={buttonVariants({ variant: 'outline', size: 'sm' })}
                    href="#/collection"
                  >
                    {t('products.empty.action')}
                  </a>
                }
              />
            )
          ) : (
            <div className="flex flex-col gap-3">
              <div id="products-table">
                <ProductTable
                  rows={items}
                  onKeywordSelect={(value) => {
                    setKeywordId(value);
                    setPageIndex(0);
                  }}
                  platforms={platforms}
                  selectedIds={selectedIds}
                  onToggleRow={toggleRow}
                  onToggleAll={toggleAll}
                  onOpenDrawer={setDrawerTarget}
                  onDeleteRow={(row) => {
                    requestDelete([row]);
                  }}
                />
              </div>
              <ProductPager
                pageIndex={pageIndex}
                pageCount={pageCount}
                rangeStart={rangeStart}
                rangeEnd={rangeEnd}
                total={total}
                onPageChange={goToPage}
              />
              {selectedRows.length === 0 ? null : <div className="h-16" aria-hidden="true" />}
            </div>
          )}
        </>
      )}
      <EntityDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
      <DeleteProductsDialog
        targets={deleteTargets ?? []}
        open={deleteTargets !== null}
        deleting={deleting}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTargets(null);
          }
        }}
        onConfirm={() => {
          void deleteRequested();
        }}
      />
    </PageShell>
  );
}
