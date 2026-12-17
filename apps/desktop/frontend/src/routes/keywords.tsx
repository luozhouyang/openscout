import type { KeywordListInput, KeywordListResult } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { EmptyState } from '../components/empty-state';
import { LoadingState } from '../components/loading-state';
import { PageHeader } from '../components/page-header';
import { PageShell } from '../components/page-shell';
import { SelectField } from '../components/select-field';
import { redactFailureReason } from '../components/task-diagnostics';
import { KeywordDetailDrawer } from '../features/keywords/keyword-detail-drawer';
import { KeywordSummaryTable } from '../features/keywords/keyword-summary-table';
import { MetricImportDialog } from '../features/keywords/metric-import-dialog';
import { KeywordsService } from '../lib/bindings';
import { useBindingQuery } from '../hooks/use-binding-query';
import { useT } from '../i18n';

const PAGE_SIZE = 50;

function errorText(error: Error | null | undefined, fallback: string): string {
  const message = error?.message?.trim();
  if (message === undefined || message.length === 0) {
    return fallback;
  }
  return redactFailureReason(message) ?? fallback;
}

/** Keyword workspace: filters, library table, detail drawer and metric import. */
export function KeywordsPage() {
  const t = useT();
  const [queryDraft, setQueryDraft] = useState('');
  const [marketDraft, setMarketDraft] = useState('');
  const [query, setQuery] = useState<string | undefined>(undefined);
  const [marketId, setMarketId] = useState<string | undefined>(undefined);
  const [platformId, setPlatformId] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);

  const listInput: KeywordListInput = {
    limit: PAGE_SIZE,
    offset: pageIndex * PAGE_SIZE,
    ...(query === undefined ? {} : { query }),
    ...(marketId === undefined ? {} : { marketId }),
    ...(platformId === '' ? {} : { platformId }),
  };
  const listQuery = useBindingQuery(
    ['keywords', 'list', listInput],
    () =>
      KeywordsService.ListKeywords(
        listInput as unknown as Parameters<typeof KeywordsService.ListKeywords>[0],
      ) as unknown as Promise<KeywordListResult>,
  );
  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : pageIndex * PAGE_SIZE + 1;
  const rangeEnd = pageIndex * PAGE_SIZE + items.length;

  useEffect(() => {
    if (listQuery.data === undefined) {
      return;
    }
    if (pageIndex > pageCount - 1) {
      setPageIndex(pageCount - 1);
    }
  }, [listQuery.data, pageIndex, pageCount]);

  const applyFilters = (): void => {
    const trimmedQuery = queryDraft.trim();
    const trimmedMarket = marketDraft.trim();
    setQuery(trimmedQuery === '' ? undefined : trimmedQuery);
    setMarketId(trimmedMarket === '' ? undefined : trimmedMarket);
    setPageIndex(0);
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    applyFilters();
  };

  const resetFilters = (): void => {
    setQueryDraft('');
    setMarketDraft('');
    setQuery(undefined);
    setMarketId(undefined);
    setPlatformId('');
    setPageIndex(0);
  };

  const hasFilters = query !== undefined || marketId !== undefined || platformId !== '';

  return (
    <PageShell>
      <PageHeader
        title={t('keywords.page.title')}
        description={t('keywords.page.description')}
        actions={
          <>
            <MetricImportDialog />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void listQuery.refetch();
              }}
            >
              <RefreshCw aria-hidden="true" />
              {t('keywords.page.refresh')}
            </Button>
          </>
        }
      />

      <form
        className="flex flex-wrap items-end gap-3 rounded-lg border border-border p-3"
        onSubmit={submit}
      >
        <div className="flex min-w-48 flex-1 flex-col gap-1.5">
          <Label htmlFor="keywords-search">{t('keywords.page.searchLabel')}</Label>
          <Input
            id="keywords-search"
            placeholder={t('keywords.page.searchPlaceholder')}
            value={queryDraft}
            onChange={(event) => {
              setQueryDraft(event.target.value);
            }}
          />
        </div>
        <SelectField
          id="keywords-platform"
          className="w-44"
          label={t('keywords.page.platformLabel')}
          value={platformId}
          options={[
            { value: '', label: t('keywords.page.platformAll') },
            { value: 'amazon', label: t('keywords.page.platform.amazon') },
            { value: 'etsy', label: t('keywords.page.platform.etsy') },
            { value: 'temu', label: t('keywords.page.platform.temu') },
          ]}
          onValueChange={(value) => {
            setPlatformId(value);
            setPageIndex(0);
          }}
        />
        <div className="flex w-44 flex-col gap-1.5">
          <Label htmlFor="keywords-market">{t('keywords.page.marketLabel')}</Label>
          <Input
            id="keywords-market"
            placeholder={t('keywords.page.marketPlaceholder')}
            value={marketDraft}
            onChange={(event) => {
              setMarketDraft(event.target.value);
            }}
          />
        </div>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm">
            <Search aria-hidden="true" />
            {t('keywords.page.search')}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
            {t('keywords.page.reset')}
          </Button>
        </div>
      </form>

      {listQuery.data === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          {t('keywords.page.count', { count: total })}
        </p>
      )}

      {listQuery.isLoading && listQuery.data === undefined ? (
        <LoadingState label={t('keywords.loading')} rows={6} />
      ) : listQuery.error !== null && listQuery.error !== undefined ? (
        <EmptyState
          title={t('keywords.load.error.title')}
          description={errorText(listQuery.error, t('keywords.load.error.fallback'))}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void listQuery.refetch();
              }}
            >
              {t('keywords.retry')}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        hasFilters ? (
          <EmptyState
            title={t('keywords.empty.filteredTitle')}
            description={t('keywords.empty.filteredDescription')}
            action={
              <Button type="button" variant="outline" size="sm" onClick={resetFilters}>
                {t('keywords.empty.clearFilters')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            title={t('keywords.empty.title')}
            description={t('keywords.empty.description')}
          />
        )
      ) : (
        <div className="flex flex-col gap-3">
          <KeywordSummaryTable
            rows={items}
            onOpen={(keyword) => {
              setSelectedId(keyword.id);
            }}
          />
          {total > PAGE_SIZE ? (
            <nav
              aria-label={t('keywords.pagination.label')}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
            >
              <p className="text-xs text-muted-foreground">
                {t('keywords.pagination.range', {
                  start: rangeStart,
                  end: rangeEnd,
                  total,
                })}
              </p>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={t('keywords.pagination.previous')}
                  disabled={pageIndex === 0}
                  onClick={() => {
                    setPageIndex(pageIndex - 1);
                  }}
                >
                  <ChevronLeft aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  aria-label={t('keywords.pagination.next')}
                  disabled={pageIndex >= pageCount - 1}
                  onClick={() => {
                    setPageIndex(pageIndex + 1);
                  }}
                >
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            </nav>
          ) : null}
        </div>
      )}

      <KeywordDetailDrawer
        keywordId={selectedId}
        onClose={() => {
          setSelectedId(undefined);
        }}
      />
    </PageShell>
  );
}
