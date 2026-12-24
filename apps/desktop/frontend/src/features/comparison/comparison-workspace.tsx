import type { ComparisonResult, ProductDecision, ProductSummary } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { CircleAlert, GitCompareArrows } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { ComparisonService, ProductsService } from '../../lib/bindings';
import { ComparisonSummary } from './comparison-summary';
import { ComparisonTable } from './comparison-table';
import { ProductPicker } from './product-picker';

interface WorkspaceNotice {
  kind: 'updated' | 'error';
  message: string;
}

/** Reads unique comparison ids (max 5) from a `#/compare?ids=a,b,c` hash. */
export function parseComparisonIdsFromHash(hash: string): string[] {
  const queryStart = hash.indexOf('?');
  if (queryStart === -1) {
    return [];
  }
  const raw = new URLSearchParams(hash.slice(queryStart + 1)).get('ids');
  if (raw === null) {
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id === '' || seen.has(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
    if (ids.length === 5) {
      break;
    }
  }
  return ids;
}

function comparisonErrorText(caught: unknown, fallback: string): string {
  if (caught instanceof Error) {
    return redactFailureReason(caught.message) ?? fallback;
  }
  return fallback;
}

/**
 * Product Comparison workspace (Phase 1 deterministic).
 *
 * Products and comparison results come from real IPC queries; decisions write
 * back through `ProductsService.UpdateProduct` (watch/pursue/reject). The
 * selected ids live in the URL hash so a comparison can be deep-linked without
 * creating any persisted comparison or project table.
 */
export function ComparisonWorkspace() {
  const t = useT();
  const initialIds = useState(() => parseComparisonIdsFromHash(window.location.hash))[0];
  const [selectedIds, setSelectedIds] = useState<string[]>(initialIds);
  const [compareIds, setCompareIds] = useState<string[]>(initialIds);
  const [pendingDecision, setPendingDecision] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<WorkspaceNotice | undefined>(undefined);

  const productsInput = { limit: 100, offset: 0 };
  const productsQuery = useBindingQuery(['products', 'list', productsInput], () =>
    ProductsService.ListProducts(
      productsInput as Parameters<typeof ProductsService.ListProducts>[0],
    ),
  );
  const rawProducts = (productsQuery.data as { items?: unknown } | undefined)?.items;
  const products: ProductSummary[] = Array.isArray(rawProducts)
    ? (rawProducts as ProductSummary[])
    : [];
  const productsError =
    productsQuery.error === null || productsQuery.error === undefined
      ? undefined
      : comparisonErrorText(productsQuery.error, t('comparison.selection.error'));

  const compareEnabled = compareIds.length >= 3 && compareIds.length <= 5;
  const compareQueryKey = { productIds: compareIds };
  const compareQuery = useBindingQuery(
    ['comparison', 'compare', compareQueryKey],
    () =>
      ComparisonService.Compare(compareQueryKey as Parameters<typeof ComparisonService.Compare>[0]),
    { enabled: compareEnabled },
  );
  const result =
    compareQuery.data === undefined
      ? undefined
      : (compareQuery.data as unknown as ComparisonResult);
  const compareError =
    compareQuery.error === null || compareQuery.error === undefined
      ? undefined
      : comparisonErrorText(compareQuery.error, t('comparison.compare.error.fallback'));

  const toggleProduct = (id: string): void => {
    setNotice(undefined);
    setSelectedIds((previous) => {
      if (previous.includes(id)) {
        return previous.filter((value) => value !== id);
      }
      if (previous.length >= 5) {
        return previous;
      }
      return [...previous, id];
    });
  };

  const applyComparison = (): void => {
    if (selectedIds.length < 3 || selectedIds.length > 5) {
      return;
    }
    const ids = [...selectedIds];
    setCompareIds(ids);
    setNotice(undefined);
    const nextHash = `#/compare?ids=${ids.map((id) => encodeURIComponent(id)).join(',')}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  const clearSelection = (): void => {
    setSelectedIds([]);
    setCompareIds([]);
    setNotice(undefined);
    if (window.location.hash.startsWith('#/compare')) {
      window.history.replaceState(null, '', '#/compare');
    }
  };

  const updateDecision = async (productId: string, decision: ProductDecision): Promise<void> => {
    const item = result?.items.find((candidate) => candidate.product.id === productId);
    const productName =
      item?.product.canonicalName ??
      products.find((product) => product.id === productId)?.canonicalName ??
      productId;
    setPendingDecision(`${productId}:${decision}`);
    setNotice(undefined);
    try {
      await ProductsService.UpdateProduct({ id: productId, decision });
      setNotice({
        kind: 'updated',
        message: t('comparison.table.updated', {
          name: productName,
          decision: t(`products.decision.${decision}`),
        }),
      });
      void compareQuery.refetch();
      void productsQuery.refetch();
    } catch (caught) {
      setNotice({
        kind: 'error',
        message: t('comparison.table.updateError', {
          message: comparisonErrorText(caught, t('comparison.compare.error.fallback')),
        }),
      });
    } finally {
      setPendingDecision(undefined);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <ProductPicker
        products={products}
        selectedIds={selectedIds}
        loading={productsQuery.isLoading && productsQuery.data === undefined}
        error={productsError}
        onToggle={toggleProduct}
        onCompare={applyComparison}
        onClear={clearSelection}
      />

      {notice === undefined ? null : (
        <Alert variant={notice.kind === 'error' ? 'destructive' : 'default'}>
          <CircleAlert />
          <AlertTitle>
            {notice.kind === 'error'
              ? t('comparison.compare.error.title')
              : t('comparison.summary.title')}
          </AlertTitle>
          <AlertDescription>{notice.message}</AlertDescription>
        </Alert>
      )}

      {!compareEnabled ? (
        <EmptyState
          icon={GitCompareArrows}
          title={t('comparison.compare.empty.title')}
          description={t('comparison.compare.empty.description')}
        />
      ) : compareError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('comparison.compare.error.title')}</AlertTitle>
          <AlertDescription>
            <p>{compareError}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                void compareQuery.refetch();
              }}
            >
              {t('comparison.compare.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : result === undefined ? (
        <LoadingState label={t('comparison.compare.loading')} rows={4} />
      ) : (
        <>
          <ComparisonSummary summary={result.summary} />
          <ComparisonTable
            result={result}
            pendingDecision={pendingDecision}
            onSetDecision={(productId, decision) => {
              void updateDecision(productId, decision);
            }}
          />
        </>
      )}
    </div>
  );
}
