import type {
  Platform,
  ProductDecision,
  ProductListInput,
  ProductStatus,
  ProductSummary,
} from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button, buttonVariants } from '@product-scout/ui/components/button';
import { Tabs, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';
import { Archive, CircleAlert, Download, GitMerge, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { MISSING_VALUE } from '../features/products/format';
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
import { ProductTable } from '../features/products/product-table';
import { EntityDrawer, type EntityDrawerTarget } from '../features/products/entity-drawer';
import { useIpcQuery } from '../hooks/use-ipc-query';
import { useT } from '../i18n';
import { invokeIpc } from '../lib/ipc';

/** First page size; the header states how many of the total are shown. */
const PAGE_SIZE = 100;

/** Workflow tabs. Pending merges is a queue with its own header entry. */
const VIEWS: readonly ProductView[] = [
  'all',
  'provisional',
  'watch',
  'pursue',
  'reject',
  'archived',
];

const MERGE_VIEW: ProductView = 'pendingMerges';

interface ViewFilters {
  status?: ProductStatus;
  decision?: ProductDecision;
  /** The archived view opts in explicitly; every other view hides archived rows. */
  includeArchived?: boolean;
}

function viewFilters(view: ProductView): ViewFilters {
  switch (view) {
    case 'provisional':
      return { status: 'provisional' };
    case 'archived':
      return { status: 'archived', includeArchived: true };
    case 'watch':
      return { decision: 'watch' };
    case 'pursue':
      return { decision: 'pursue' };
    case 'reject':
      return { decision: 'reject' };
    default:
      return {};
  }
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

/**
 * Product workspace: the decision table, filters, batch actions and the merge
 * review queue. Metrics the read model omits stay visible as em dashes rather
 * than being turned into zeros.
 */
export function ProductsPage() {
  const t = useT();
  const [view, setView] = useState<ProductView>('all');
  const [platformId, setPlatformId] = useState('');
  const [keywordId, setKeywordId] = useState('');
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [sort, setSort] = useState<ProductSort>('lastSeen');
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [mergeSelection, setMergeSelection] = useState<ProductSummary[] | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [drawerTarget, setDrawerTarget] = useState<EntityDrawerTarget | null>(null);

  // A new view or filter produces a different row set; keeping hidden ids in
  // the selection would make the batch count disagree with the visible table.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [view, platformId, keywordId, query, sort]);

  const platformsQuery = useIpcQuery('platforms.list');
  const platforms: readonly Platform[] = Array.isArray(platformsQuery.data)
    ? platformsQuery.data
    : [];
  const keywordFacetsQuery = useIpcQuery('products.listKeywordFacets');
  const keywordFacets = Array.isArray(keywordFacetsQuery.data) ? keywordFacetsQuery.data : [];

  const listInput: ProductListInput & { includeArchived?: boolean } = {
    limit: PAGE_SIZE,
    offset: 0,
    sort,
    ...(platformId === '' ? {} : { platformId }),
    ...(keywordId === '' ? {} : { keywordId }),
    ...(query === undefined ? {} : { query }),
    ...viewFilters(view),
  };
  const listQuery = useIpcQuery('products.list', listInput, {
    enabled: view !== 'pendingMerges',
  });
  const matchQueue = useIpcQuery(
    'products.listMatches',
    { limit: PAGE_SIZE },
    {
      enabled: view === 'pendingMerges',
    },
  );
  const badgeQuery = useIpcQuery('products.listMatches', { limit: 1 });

  // Archived rows are read-only, so batch writes are disabled in that view.
  const archivedView = view === 'archived';
  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const pendingTotal = badgeQuery.data?.total ?? 0;
  const selectedRows = items.filter((row) => selectedIds.has(row.id));

  const refetchAll = (): void => {
    void listQuery.refetch();
    void matchQueue.refetch();
    void badgeQuery.refetch();
    void keywordFacetsQuery.refetch();
  };

  const clearFilters = (): void => {
    setPlatformId('');
    setKeywordId('');
    setQuery(undefined);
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
  ): Promise<void> => {
    setActionError(null);
    try {
      await action();
    } catch (caught) {
      setActionError(
        t(errorKey, {
          message: caughtMessage(caught, t('products.actions.error.fallback')),
        }),
      );
      return;
    }
    setSelectedIds(new Set());
    refetchAll();
  };

  const applyDecision = (decision: ProductDecision): Promise<void> =>
    runBatchAction(
      () =>
        Promise.all(
          selectedRows.map((row) => invokeIpc('products.update', { id: row.id, decision })),
        ),
      'products.actions.error.decision',
    );

  const archiveSelected = (): Promise<void> =>
    runBatchAction(
      () => Promise.all(selectedRows.map((row) => invokeIpc('products.archive', { id: row.id }))),
      'products.actions.error.archive',
    );

  const resolveMatch = async (input: MergeResolveInput): Promise<unknown> => {
    const result = await invokeIpc('products.resolveMatch', input);
    refetchAll();
    return result;
  };

  const mergeSelectionInto = async (target: ProductSummary): Promise<unknown> => {
    const sourceIds = (mergeSelection ?? [])
      .map((product) => product.id)
      .filter((id) => id !== target.id);
    const result = await invokeIpc('products.merge', { targetId: target.id, sourceIds });
    setMergeSelection(null);
    setSelectedIds(new Set());
    refetchAll();
    return result;
  };

  const exportCsv = (): void => {
    if (typeof URL.createObjectURL !== 'function') {
      return;
    }
    const header = [
      t('products.columns.product'),
      t('products.columns.status'),
      t('products.filters.decision'),
      t('products.columns.platforms'),
      t('products.columns.price'),
      t('products.columns.reviews'),
      t('products.columns.opportunity'),
      t('products.columns.margin'),
      t('products.columns.lastSeen'),
    ];
    const lines = [
      header,
      ...items.map((row) => [
        row.canonicalName,
        row.status,
        row.decision,
        row.platforms.join(' | '),
        row.priceRanges.map((range) => `${range.currency} ${range.min}-${range.max}`).join(' | '),
        row.reviewCount === undefined ? '' : String(row.reviewCount),
        row.opportunityScore === undefined ? '' : String(row.opportunityScore),
        row.profitMargin === undefined ? '' : String(row.profitMargin),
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
                }}
              >
                <GitMerge aria-hidden="true" />
                {t('products.views.pendingMerges')}
                <Badge variant="secondary">{pendingTotal}</Badge>
              </Button>
            )}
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
          setMergeSelection(null);
          setActionError(null);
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
              }}
            >
              {t('products.merge.back')}
            </Button>
          </div>
          <MergeReview
            groups={matchQueue.data?.groups ?? []}
            onResolve={resolveMatch}
            labels={mergeLabels}
            platforms={platforms}
          />
        </section>
      ) : (
        <>
          <ProductFilters
            platforms={platforms}
            platformId={platformId}
            onPlatformChange={setPlatformId}
            keywordId={keywordId}
            keywordFacets={keywordFacets}
            onKeywordChange={setKeywordId}
            sort={sort}
            onSortChange={setSort}
            query={query}
            onSearch={setQuery}
            onClearAll={clearFilters}
          />

          {listQuery.data === undefined ? null : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                {total > items.length
                  ? t('products.countLimited', { count: total, shown: items.length })
                  : t('products.count', { count: total })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={items.length === 0}
                onClick={exportCsv}
              >
                <Download aria-hidden="true" />
                {t('products.actions.exportCsv')}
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
            ) : view !== 'all' ? (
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
            <ProductTable
              rows={items}
              onKeywordSelect={setKeywordId}
              platforms={platforms}
              selectedIds={selectedIds}
              onToggleRow={toggleRow}
              onToggleAll={toggleAll}
              onOpenDrawer={setDrawerTarget}
            />
          )}
        </>
      )}
      <EntityDrawer target={drawerTarget} onClose={() => setDrawerTarget(null)} />
    </PageShell>
  );
}
